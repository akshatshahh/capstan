import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Capability, RunResult, Step } from "./schema.js";
import { CapabilitySchema } from "./schema.js";
import { defaultPolicy, enforce, type Policy } from "./policy.js";
import { RunLogger } from "./logger.js";
import { WebSurface } from "./surface.js";

const interpolate = (value: string | undefined, inputs: Record<string, unknown>) => value?.replace(/\{\{(\w+)\}\}/g, (_, key) => String(inputs[key] ?? ""));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class ReplayEngine {
  constructor(private surface: WebSurface, private policy: Policy = defaultPolicy) {}

  async run(raw: Capability, inputs: Record<string, unknown>, opts: { logPath: string; tenant?: string } ): Promise<RunResult> {
    const started = Date.now(); const runId = randomUUID(); const log = new RunLogger(opts.logPath, runId);
    const parsed = CapabilitySchema.safeParse(raw);
    if (!parsed.success) return { status: "failure", runId, code: "INVALID_INPUT", message: parsed.error.message, retryable: false, durationMs: Date.now() - started };
    const capability = parsed.data;
    for (const [key, spec] of Object.entries(capability.inputs)) {
      if (spec.required && inputs[key] === undefined) return { status: "failure", runId, code: "INVALID_INPUT", message: `missing ${key}`, retryable: false, durationMs: Date.now() - started };
      if (spec.pattern && !new RegExp(spec.pattern).test(String(inputs[key]))) return { status: "failure", runId, code: "INVALID_INPUT", message: `${key} has invalid format`, retryable: false, durationMs: Date.now() - started };
    }
    const tenant = opts.tenant ? capability.tenantOverrides[opts.tenant] : undefined;
    const entrypoint = tenant?.entrypoint ?? capability.entrypoint;
    const outputs: Record<string, unknown> = {};
    await log.event("run.started", { capabilityId: capability.id, inputs });
    for (const step of capability.steps) {
      try { enforce(this.policy, entrypoint, step); }
      catch (e) { return this.fail(runId, started, "POLICY_BLOCKED", step.id, String(e), false, log); }
      await log.event("step.started", { stepId: step.id, action: step.action });
      let lastError: unknown;
      for (let attempt = 1; attempt <= step.retry.attempts; attempt++) {
        try {
          await this.execute(step, interpolate(step.value, inputs), outputs, entrypoint, tenant?.locatorOverrides);
          lastError = undefined; break;
        } catch (error) { lastError = error; await log.event("step.retry", { stepId: step.id, attempt, error: String(error) }); await sleep(step.retry.delayMs); }
      }
      if (lastError) {
        const outcome = await this.detectOutcome(capability);
        if (outcome) return { status: "business_outcome", runId, code: outcome, stepId: step.id, durationMs: Date.now() - started };
        const evidence = `evidence/runtime/${runId}-${step.id}.png`; await mkdir(dirname(evidence), { recursive: true }); await this.surface.screenshot(evidence);
        await log.event("intervention.requested", { stepId: step.id, reason: String(lastError), evidence });
        return { status: "intervention_required", runId, requestId: randomUUID(), stepId: step.id, reason: String(lastError), resumeToken: randomUUID(), durationMs: Date.now() - started };
      }
      await log.event("step.completed", { stepId: step.id });
      const outcome = await this.detectOutcome(capability);
      if (outcome) {
        await log.event("run.business_outcome", { stepId: step.id, code: outcome });
        return { status: "business_outcome", runId, code: outcome, stepId: step.id, durationMs: Date.now() - started };
      }
    }
    const checkpoint = this.surface.locator(capability.checkpoint.target).filter({ hasText: capability.checkpoint.textMatches }).first();
    if (!await checkpoint.isVisible().catch(() => false)) return this.fail(runId, started, "CHECKPOINT_FAILED", undefined, "final checkpoint not visible", false, log);
    await log.event("run.succeeded", { outputs });
    return { status: "success", runId, outputs, durationMs: Date.now() - started };
  }
  private async detectOutcome(capability: Capability): Promise<string | undefined> {
    for (const outcome of capability.outcomes) {
      const found = this.surface.locator(outcome.target).filter({ hasText: outcome.textMatches }).first();
      if (await found.isVisible().catch(() => false)) return outcome.code;
    }
  }

  private async execute(step: Step, value: string | undefined, outputs: Record<string, unknown>, entrypoint: string, overrides?: Record<string, NonNullable<Step["target"]>>) {
    if (this.surface.controlOwner !== "automation") throw new Error("session is controlled by operator");
    if (step.action === "goto") return void await this.surface.page.goto(value || entrypoint, { waitUntil: "domcontentloaded", timeout: step.timeoutMs });
    const locator = this.surface.locator(step.target!, overrides, step.id).first();
    if (step.action === "click") await locator.click({ timeout: step.timeoutMs });
    if (step.action === "fill") await locator.fill(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "select") await locator.selectOption(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "extract") outputs[step.output!] = (await locator.textContent({ timeout: step.timeoutMs }))?.trim();
    if (step.action === "assert") await locator.waitFor({ state: step.waitFor === "hidden" ? "hidden" : "visible", timeout: step.timeoutMs });
  }
  private async fail(runId: string, started: number, code: "POLICY_BLOCKED" | "CHECKPOINT_FAILED", stepId: string | undefined, message: string, retryable: boolean, log: RunLogger): Promise<RunResult> {
    await log.event("run.failed", { code, stepId, message });
    return { status: "failure", runId, code, stepId, message, retryable, durationMs: Date.now() - started };
  }
}
