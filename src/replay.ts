import { randomUUID } from "node:crypto";
import type { Capability, RunResult, Step } from "./schema.js";
import { CapabilitySchema } from "./schema.js";
import { defaultPolicy, enforce, type Policy } from "./policy.js";
import { RunLogger } from "./logger.js";
import { HandoffController, type OperatorHandler } from "./handoff.js";
import { WebSurface } from "./surface.js";

const interpolate = (value: string | undefined, inputs: Record<string, unknown>) =>
  value?.replace(/\{\{(\w+)\}\}/g, (_, key) => String(inputs[key] ?? ""));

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
      return { status: "failure", runId, code: "INVALID_INPUT", message: parsed.error.message, retryable: false, durationMs: Date.now() - started };
    }
    const capability = parsed.data;
    for (const [key, spec] of Object.entries(capability.inputs)) {
      if (spec.required && inputs[key] === undefined) {
        return { status: "failure", runId, code: "INVALID_INPUT", message: `missing ${key}`, retryable: false, durationMs: Date.now() - started };
      }
      if (spec.pattern && !new RegExp(spec.pattern).test(String(inputs[key]))) {
        return { status: "failure", runId, code: "INVALID_INPUT", message: `${key} has invalid format`, retryable: false, durationMs: Date.now() - started };
      }
    }

    const tenant = opts.tenant ? capability.tenantOverrides[opts.tenant] : undefined;
    const entrypoint = tenant?.entrypoint ?? capability.entrypoint;
    const outputs: Record<string, unknown> = {};
    const handoff = new HandoffController(this.surface, log);
    await log.event("run.started", { capabilityId: capability.id, inputs });

    for (const step of capability.steps) {
      try {
        enforce(this.policy, entrypoint, step);
      } catch (error) {
        return this.fail(runId, started, "POLICY_BLOCKED", step.id, String(error), false, log);
      }
      await log.event("step.started", { stepId: step.id, action: step.action });
      const executed = await this.tryStep(step, interpolate(step.value, inputs), outputs, entrypoint, tenant?.locatorOverrides, log);
      if (!executed.ok) {
        const outcome = await this.detectOutcome(capability);
        if (outcome) {
          await log.event("run.business_outcome", { stepId: step.id, code: outcome });
          return { status: "business_outcome", runId, code: outcome, stepId: step.id, durationMs: Date.now() - started };
        }
        const recovered = await this.intervene(handoff, opts.onIntervention, executed.error, { capabilityId: capability.id, expected: step.action }, step.id, runId, started);
        if (recovered.status !== "resumed") return recovered.result;
        const retried = await this.tryStep(step, interpolate(step.value, inputs), outputs, entrypoint, tenant?.locatorOverrides, log);
        if (!retried.ok) {
          return this.fail(runId, started, "UNEXPECTED_STATE", step.id, retried.error, true, log, recovered.evidence);
        }
      }
      await log.event("step.completed", { stepId: step.id });
      const outcome = await this.detectOutcome(capability);
      if (outcome) {
        await log.event("run.business_outcome", { stepId: step.id, code: outcome });
        return { status: "business_outcome", runId, code: outcome, stepId: step.id, durationMs: Date.now() - started };
      }
      const dialog = await this.detectUnexpectedDialog(capability);
      if (dialog) {
        const recovered = await this.intervene(handoff, opts.onIntervention, `unexpected dialog: ${dialog}`, { capabilityId: capability.id }, step.id, runId, started);
        if (recovered.status !== "resumed") return recovered.result;
      }
    }

    try {
      const checkpoint = (await this.surface.locator(capability.checkpoint.target)).filter({ hasText: capability.checkpoint.textMatches }).first();
      if (!await checkpoint.isVisible().catch(() => false)) {
        return this.fail(runId, started, "CHECKPOINT_FAILED", undefined, "final checkpoint not visible", false, log);
      }
    } catch (error) {
      return this.fail(runId, started, "CHECKPOINT_FAILED", undefined, String(error), false, log);
    }
    await log.event("run.succeeded", { outputs });
    return { status: "success", runId, outputs, durationMs: Date.now() - started };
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
        await this.execute(step, value, outputs, entrypoint, overrides);
        return { ok: true };
      } catch (error) {
        lastError = String(error);
        await log.event("step.retry", { stepId: step.id, attempt, error: lastError });
        await sleep(step.retry.delayMs);
      }
    }
    return { ok: false, error: lastError };
  }

  private async detectOutcome(capability: Capability): Promise<string | undefined> {
    for (const outcome of capability.outcomes) {
      try {
        const found = (await this.surface.locator(outcome.target, undefined, undefined, 150)).filter({ hasText: outcome.textMatches }).first();
        if (await found.isVisible().catch(() => false)) return outcome.code;
      } catch {
        continue;
      }
    }
  }

  private async detectUnexpectedDialog(capability: Capability): Promise<string | undefined> {
    try {
      const alert = await this.surface.locator({ role: "alert", fallbacks: [] }, undefined, undefined, 150);
      const text = (await alert.textContent())?.trim() ?? "";
      if (!text) return;
      const known = capability.outcomes.some(outcome =>
        text.includes(outcome.textMatches || outcome.target.text || "")
      );
      return known ? undefined : text;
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
    runId: string,
    started: number
  ): Promise<{ status: "resumed"; evidence?: string } | { status: "stopped"; result: RunResult }> {
    const request = await handoff.escalate(reason, context, stepId);
    if (!onIntervention) {
      return {
        status: "stopped",
        result: {
          status: "intervention_required",
          runId,
          requestId: request.requestId,
          stepId,
          reason: request.reason,
          resumeToken: request.resumeToken,
          evidence: request.evidence,
          durationMs: Date.now() - started
        }
      };
    }
    const decision = await onIntervention(request);
    if ("abort" in decision) {
      return {
        status: "stopped",
        result: {
          status: "intervention_required",
          runId,
          requestId: request.requestId,
          stepId,
          reason: request.reason,
          resumeToken: request.resumeToken,
          evidence: request.evidence,
          durationMs: Date.now() - started
        }
      };
    }
    await handoff.resume(request.resumeToken, decision.note);
    return { status: "resumed", evidence: request.evidence };
  }

  private async execute(
    step: Step,
    value: string | undefined,
    outputs: Record<string, unknown>,
    entrypoint: string,
    overrides?: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"]
  ) {
    if (step.action === "goto") {
      await this.surface.act({ ...step, action: "goto" }, value || entrypoint, outputs);
      return;
    }
    const locator = (await this.surface.locator(step.target!, overrides, step.id, step.timeoutMs)).first();
    if (this.surface.controlOwner !== "automation") throw new Error("session is controlled by operator");
    if (step.action === "click") await locator.click({ timeout: step.timeoutMs });
    if (step.action === "fill") await locator.fill(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "select") await locator.selectOption(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "extract") outputs[step.output!] = (await locator.textContent({ timeout: step.timeoutMs }))?.trim();
    if (step.action === "assert") {
      await locator.waitFor({ state: step.waitFor === "hidden" ? "hidden" : "visible", timeout: step.timeoutMs });
    }
  }

  private async fail(
    runId: string,
    started: number,
    code: "POLICY_BLOCKED" | "CHECKPOINT_FAILED" | "UNEXPECTED_STATE",
    stepId: string | undefined,
    message: string,
    retryable: boolean,
    log: RunLogger,
    evidence?: string
  ): Promise<RunResult> {
    await log.event("run.failed", { code, stepId, message });
    return { status: "failure", runId, code, stepId, message, evidence, retryable, durationMs: Date.now() - started };
  }
}
