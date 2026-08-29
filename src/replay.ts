import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Capability, HardFailure, Locator, RunResult, Step } from "./schema.js";
import { CapabilitySchema } from "./schema.js";
import { defaultPolicy, enforce, type Policy } from "./policy.js";
import { RunLogger } from "./logger.js";
import { HandoffController, type OperatorHandler } from "./handoff.js";
import { WebSurface } from "./surface.js";

const interpolate = (value: string | undefined, inputs: Record<string, unknown>, extra: Record<string, string> = {}) =>
  value?.replace(/\{\{(\w+)\}\}/g, (_, key) => String(inputs[key] ?? extra[key] ?? ""));

const bindRoute = (template: string, inputs: Record<string, unknown>) =>
  template.replace(/:(\w+)/g, (_, key) => (inputs[key] === undefined ? `:${key}` : String(inputs[key])));

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class ReplayEngine {
  constructor(private surface: WebSurface, private policy: Policy = defaultPolicy) {}

  async run(raw: Capability, inputs: Record<string, unknown>, opts: {
    logPath: string;
    tenant?: string;
    onIntervention?: OperatorHandler;
  }): Promise<RunResult> {
    const started = Date.now();
    const runId = randomUUID();
    const log = new RunLogger(opts.logPath, runId);
    const parsed = CapabilitySchema.safeParse(raw);
    if (!parsed.success) {
      return this.hard(runId, started, "INVALID_INPUT", undefined, undefined, "valid capability", parsed.error.message, false, log);
    }
    const capability = parsed.data;
    for (const [key, spec] of Object.entries(capability.inputs)) {
      if (spec.required && inputs[key] === undefined) {
        return this.hard(runId, started, "INVALID_INPUT", undefined, undefined, `required input ${key}`, "missing", false, log);
      }
      if (spec.pattern && !new RegExp(spec.pattern).test(String(inputs[key]))) {
        return this.hard(runId, started, "INVALID_INPUT", undefined, undefined, spec.pattern, String(inputs[key]), false, log);
      }
    }

    const tenant = opts.tenant ? capability.tenantOverrides[opts.tenant] : undefined;
    const entrypoint = tenant?.entrypoint ?? capability.entrypoint;
    const extras = { entrypoint };
    const outputs: Record<string, unknown> = {};
    const recoveries: Array<{ code: string; recovery: string; stepId: string }> = [];
    const handoff = new HandoffController(this.surface, log);
    await log.event("run.started", {
      capabilityId: capability.id,
      schemaVersion: capability.schemaVersion,
      tenant: opts.tenant,
      routeTemplates: capability.routeTemplates,
      inputs
    });

    for (const [stepIndex, step] of capability.steps.entries()) {
      try {
        enforce(this.policy, entrypoint, step);
      } catch (error) {
        return this.hard(runId, started, "POLICY_BLOCKED", step.id, stepIndex, `risk=${step.risk}`, String(error), false, log);
      }
      await log.event("step.started", { stepId: step.id, stepIndex, action: step.action, risk: step.risk });
      const rawValue = interpolate(step.value, inputs, extras);
      const value = step.action === "goto" ? bindRoute(rawValue || entrypoint, inputs) : rawValue;
      const executed = await this.tryStep(step, value, outputs, entrypoint, tenant?.locatorOverrides, log);
      if (!executed.ok) {
        const classified = await this.classify(capability, step, stepIndex, runId, started, log, recoveries);
        if (classified) return classified;
        if (recoveries.at(-1)?.stepId === step.id) {
          const retried = await this.tryStep(step, value, outputs, entrypoint, tenant?.locatorOverrides, log);
          if (retried.ok) {
            await log.event("step.completed", { stepId: step.id, stepIndex, recovered: true });
            continue;
          }
        }
        const intervened = await this.intervene(handoff, opts.onIntervention, executed.error, {
          capabilityId: capability.id,
          expected: step.action,
          observed: executed.error
        }, step.id, stepIndex, runId, started);
        if (intervened.status !== "resumed") return intervened.result;
        const after = await this.tryStep(step, value, outputs, entrypoint, tenant?.locatorOverrides, log);
        if (!after.ok) {
          const evidence = await this.capture(runId, step.id);
          return this.hard(runId, started, "UNEXPECTED_STATE", step.id, stepIndex, step.action, after.error, true, log, evidence);
        }
      }
      await log.event("step.completed", { stepId: step.id, stepIndex });
      const classified = await this.classify(capability, step, stepIndex, runId, started, log, recoveries);
      if (classified) return classified;
      if (step.action === "click" || step.action === "goto") {
        const dialog = await this.unexpectedDialog(capability);
        if (dialog) {
          const intervened = await this.intervene(handoff, opts.onIntervention, `unexpected dialog: ${dialog}`, {
            capabilityId: capability.id,
            expected: "declared outcome, recovery, or checkpoint",
            observed: dialog
          }, step.id, stepIndex, runId, started);
          if (intervened.status !== "resumed") return intervened.result;
        }
      }
    }

    const checkpoint = tenant?.checkpoint ?? capability.checkpoint;
    try {
      const found = (await this.surface.locator(checkpoint.target, undefined, undefined, 2000)).filter({ hasText: checkpoint.textMatches }).first();
      if (!await found.isVisible().catch(() => false)) {
        const evidence = await this.capture(runId, "checkpoint");
        return this.hard(runId, started, "CHECKPOINT_FAILED", undefined, capability.steps.length, checkpoint.textMatches ?? "checkpoint visible", "not visible", false, log, evidence);
      }
    } catch (error) {
      const evidence = await this.capture(runId, "checkpoint");
      return this.hard(runId, started, "CHECKPOINT_FAILED", undefined, capability.steps.length, "checkpoint visible", String(error), false, log, evidence);
    }

    const recovered = recoveries.find(item => item.recovery === "dismiss_interstitial" || item.recovery === "refresh_session");
    if (recovered) {
      await log.event("run.recovered", { kind: "recoverable", recoveries, outputs });
      return {
        kind: "recoverable",
        status: "recovered",
        runId,
        code: recovered.code,
        recovery: recovered.recovery as "retry_load" | "dismiss_interstitial" | "refresh_session",
        stepId: recovered.stepId,
        stepIndex: capability.steps.findIndex(step => step.id === recovered.stepId),
        outputs,
        durationMs: Date.now() - started
      };
    }
    await log.event("run.succeeded", { outputs, recoveries });
    return { kind: "success", status: "success", runId, outputs, recoveries, durationMs: Date.now() - started };
  }

  private async classify(
    capability: Capability,
    step: Step,
    stepIndex: number,
    runId: string,
    started: number,
    log: RunLogger,
    recoveries: Array<{ code: string; recovery: string; stepId: string }>
  ): Promise<RunResult | undefined> {
    const outcome = await this.detect(capability.outcomes);
    if (outcome) {
      await log.event("run.expected_outcome", { kind: "expected_outcome", stepId: step.id, stepIndex, code: outcome });
      return { kind: "expected_outcome", status: "business_outcome", runId, code: outcome, stepId: step.id, stepIndex, durationMs: Date.now() - started };
    }
    const fault = await this.detect(capability.faults);
    if (fault) {
      const evidence = await this.capture(runId, step.id);
      return this.hard(runId, started, "APPLICATION_ERROR", step.id, stepIndex, "declared success checkpoint", fault, false, log, evidence);
    }
    if (step.action === "goto" || step.action === "click") {
      await this.tryRecover(capability, step, stepIndex, log, recoveries);
    }
  }

  private async tryStep(
    step: Step,
    value: string | undefined,
    outputs: Record<string, unknown>,
    entrypoint: string,
    overrides: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"],
    log: RunLogger
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    let lastError = "unknown error";
    for (let attempt = 1; attempt <= step.retry.attempts; attempt++) {
      try {
        await this.execute(step, value, outputs, entrypoint, overrides, log);
        return { ok: true };
      } catch (error) {
        lastError = String(error);
        await log.event("step.retry", { stepId: step.id, attempt, error: lastError, recovery: "retry_load" });
        await sleep(step.retry.delayMs);
      }
    }
    return { ok: false, error: lastError };
  }

  private async tryRecover(
    capability: Capability,
    step: Step,
    stepIndex: number,
    log: RunLogger,
    bag: Array<{ code: string; recovery: string; stepId: string }>
  ): Promise<boolean> {
    for (const recovery of capability.recoveries) {
      if (recovery.recovery !== "dismiss_interstitial" || !recovery.dismiss) continue;
      try {
        if (recovery.target) {
          const probe = await this.surface.locator(recovery.target, undefined, undefined, 250);
          if (!await probe.isVisible().catch(() => false)) continue;
        }
        const button = await this.surface.locator(recovery.dismiss, undefined, undefined, 400);
        if (this.surface.controlOwner !== "automation") return false;
        await button.click({ timeout: 2000 });
        bag.push({ code: recovery.code, recovery: recovery.recovery, stepId: step.id });
        await log.event("run.recoverable", {
          kind: "recoverable",
          code: recovery.code,
          recovery: recovery.recovery,
          stepId: step.id,
          stepIndex
        });
        return true;
      } catch {
        continue;
      }
    }
    return false;
  }

  private async detect(items: Array<{ code: string; target: Locator; textMatches?: string }>): Promise<string | undefined> {
    for (const item of items) {
      try {
        const found = (await this.surface.locator(item.target, undefined, undefined, 250)).filter({ hasText: item.textMatches }).first();
        if (await found.isVisible().catch(() => false)) return item.code;
      } catch {
        continue;
      }
    }
  }

  private async unexpectedDialog(capability: Capability): Promise<string | undefined> {
    try {
      const alert = await this.surface.locator({
        primary: { kind: "role", value: "alert", confidence: 0.7 },
        fallbacks: [{ kind: "css", value: "[role=alert]", confidence: 0.5 }]
      }, undefined, undefined, 300);
      const text = (await alert.textContent())?.trim() ?? "";
      if (!text) return;
      const declared = [...capability.outcomes, ...capability.faults]
        .map(item => item.textMatches || item.code)
        .filter(Boolean);
      if (declared.some(label => text.includes(label))) return;
      return text;
    } catch {
      return;
    }
  }

  private async intervene(
    handoff: HandoffController,
    onIntervention: OperatorHandler | undefined,
    reason: string,
    context: Record<string, unknown>,
    stepId: string,
    stepIndex: number,
    runId: string,
    started: number
  ): Promise<{ status: "resumed" } | { status: "stopped"; result: RunResult }> {
    const request = await handoff.escalate(reason, context, stepId);
    const stopped = {
      kind: "intervention_required" as const,
      status: "intervention_required" as const,
      runId,
      requestId: request.requestId,
      stepId,
      stepIndex,
      reason: request.reason,
      resumeToken: request.resumeToken,
      evidence: request.evidence,
      durationMs: Date.now() - started
    };
    if (!onIntervention) return { status: "stopped", result: stopped };
    const decision = await onIntervention(request);
    if ("abort" in decision) return { status: "stopped", result: stopped };
    const captured = this.surface.takeOperatorActions();
    await handoff.resume(request.resumeToken, decision.note, decision.actions?.length ? decision.actions : captured);
    return { status: "resumed" };
  }

  private async execute(
    step: Step,
    value: string | undefined,
    outputs: Record<string, unknown>,
    entrypoint: string,
    overrides: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"],
    log: RunLogger
  ) {
    if (this.surface.controlOwner !== "automation") throw new Error("session is controlled by operator");
    if (step.action === "goto") {
      await this.surface.act({ ...step, action: "goto" }, value || entrypoint, outputs);
      return;
    }
    const { locator, hit } = await this.surface.resolve(step.target!, overrides, step.id, step.timeoutMs);
    await log.event("locator.resolved", { stepId: step.id, ...hit });
    if (hit.tier === "last_resort" && step.target) {
      const box = [step.target.primary, ...step.target.fallbacks].find(item => item.kind === "box");
      if (box && step.action === "click") {
        await this.surface.clickBox(box);
        return;
      }
    }
    if (step.action === "click") await locator.click({ timeout: step.timeoutMs });
    if (step.action === "fill") await locator.fill(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "select") await locator.selectOption(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "extract") outputs[step.output!] = (await locator.textContent({ timeout: step.timeoutMs }))?.trim();
    if (step.action === "assert") {
      await locator.waitFor({ state: step.waitFor === "hidden" ? "hidden" : "visible", timeout: step.timeoutMs });
    }
  }

  private async capture(runId: string, label: string): Promise<string> {
    const evidence = `evidence/runtime/${runId}-${label}.png`;
    await mkdir(dirname(evidence), { recursive: true });
    await this.surface.screenshot(evidence).catch(() => undefined);
    return evidence;
  }

  private async hard(
    runId: string,
    started: number,
    code: HardFailure["code"],
    stepId: string | undefined,
    stepIndex: number | undefined,
    expected: string,
    observed: string,
    retryable: boolean,
    log: RunLogger,
    evidence?: string
  ): Promise<HardFailure> {
    await log.event("run.hard_failure", { kind: "hard_failure", code, stepId, stepIndex, expected, observed, evidence });
    return {
      kind: "hard_failure",
      status: "failure",
      runId,
      code,
      stepId,
      stepIndex,
      expected,
      observed,
      message: observed,
      evidence,
      retryable,
      durationMs: Date.now() - started
    };
  }
}
