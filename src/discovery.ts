import { randomUUID } from "node:crypto";
import type { Capability, Step } from "./schema.js";
import { CapabilitySchema, StepSchema } from "./schema.js";
import { enforce, defaultPolicy } from "./policy.js";
import { RunLogger } from "./logger.js";
import { HandoffController, type OperatorHandler } from "./handoff.js";
import { WebSurface } from "./surface.js";
import { modelApiKey } from "./env.js";

export type Decision = {
  action?: Step;
  done: boolean;
  checkpoint?: Capability["checkpoint"];
  inputs?: Capability["inputs"];
  outputs?: Capability["outputs"];
  description?: string;
};

export interface DecisionProvider {
  decide(goal: string, observation: unknown, history: Step[]): Promise<Decision>;
}

const SYSTEM = `You operate a legacy member-service console through its accessibility tree.
Return JSON only. One action per turn.
Shape: {"done":boolean,"action":{"action":"goto|click|fill|select|extract|assert","target":{"role":"","name":"","label":"","text":"","css":"","fallbacks":[]},"value":"","output":""},"checkpoint":{"target":{"text":""}},"inputs":{},"outputs":{},"description":""}
Rules:
- Prefer role+name or label locators. Add a css or text fallback.
- Parameterize user-supplied data as {{memberId}} in recorded fill values.
- Never record passwords or full account numbers.
- When the goal is complete, set done=true and include checkpoint, inputs, and outputs.
- Extract the savings balance into outputs.balance when visible.`;

export class HttpModelProvider implements DecisionProvider {
  constructor(
    private key = modelApiKey(),
    private model = process.env.MODEL_NAME || "gpt-4o-mini",
    private baseUrl = (process.env.MODEL_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
  ) {}

  async decide(goal: string, observation: unknown, history: Step[]): Promise<Decision> {
    if (!this.key) throw new Error("MODEL_API_KEY is required for live discovery");
    let lastError = "model request failed";
    for (let attempt = 1; attempt <= 8; attempt++) {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: `Goal: ${goal}\nObservation: ${JSON.stringify(observation)}\nHistory: ${JSON.stringify(history)}` }
          ]
        })
      });
      if (response.ok) {
        const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
        const text = body.choices?.[0]?.message?.content ?? "{}";
        return JSON.parse(text) as Decision;
      }
      const detail = await response.text();
      lastError = `model request failed: ${response.status}`;
      const quota = /insufficient_quota|credit_balance_exhausted/i.test(detail);
      if (quota || (response.status !== 429 && response.status < 500)) {
        throw new Error(lastError);
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(attempt * 4000, 20000)));
    }
    throw new Error(lastError);
  }
}

export class ScriptedDecisionProvider implements DecisionProvider {
  constructor(private readonly script: Decision[]) {}
  async decide(): Promise<Decision> {
    return this.script.shift() ?? { done: true };
  }
}

export function bindingsFromGoal(goal: string): Record<string, string> {
  const memberId = goal.match(/\b\d{5}\b/)?.[0] ?? "10001";
  return { memberId };
}

const LOCATOR_KINDS = new Set(["role", "label", "text", "css"]);

function normalizeLocator(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const loc = raw as Record<string, unknown>;
  const fallbacks = (Array.isArray(loc.fallbacks) ? loc.fallbacks : [])
    .map(item => {
      if (typeof item === "string") return { kind: "text", value: item };
      if (!item || typeof item !== "object") return undefined;
      const fb = item as Record<string, unknown>;
      const kindRaw = String(fb.kind ?? fb.type ?? "");
      const kind = LOCATOR_KINDS.has(kindRaw) ? kindRaw
        : /id|selector|css|xpath/i.test(kindRaw) ? "css"
        : /label|placeholder/i.test(kindRaw) ? "label"
        : "text";
      const value = String(fb.value ?? fb.name ?? fb.selector ?? fb.css ?? fb.text ?? fb.label ?? "");
      if (!value) return undefined;
      return { kind, value, name: typeof fb.name === "string" ? fb.name : undefined };
    })
    .filter((item): item is { kind: string; value: string; name?: string } => Boolean(item));
  const next: Record<string, unknown> = {
    role: loc.role,
    name: loc.name,
    label: loc.label,
    text: loc.text,
    css: loc.css ?? loc.selector,
    fallbacks
  };
  if (!next.role && !next.label && !next.text && !next.css) {
    const first = fallbacks[0];
    if (!first) return undefined;
    if (first.kind === "role") next.role = first.value;
    else if (first.kind === "label") next.label = first.value;
    else if (first.kind === "css") next.css = first.value;
    else next.text = first.value;
  }
  return next;
}

function normalizeAction(raw: unknown, id: string): Step {
  const action = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return StepSchema.parse({
    id: typeof action.id === "string" ? action.id : id,
    action: action.action,
    target: normalizeLocator(action.target),
    value: action.value,
    output: action.output,
    waitFor: action.waitFor,
    timeoutMs: action.timeoutMs,
    retry: action.retry,
    risk: action.risk === "irreversible" ? "read" : action.risk
  });
}

function parameterize(step: Step, bindings: Record<string, string>): Step {
  if (step.action !== "fill" || !step.value || step.value.includes("{{")) return step;
  let value = step.value;
  for (const [name, raw] of Object.entries(bindings)) {
    if (raw && value.includes(raw)) value = value.replaceAll(raw, `{{${name}}}`);
  }
  return { ...step, value };
}

function materialize(value: string | undefined, bindings: Record<string, string>): string {
  if (!value) return "";
  return value.replace(/\{\{(\w+)\}\}/g, (_, key) => bindings[key] ?? "");
}

export class DiscoveryAgent {
  constructor(private surface: WebSurface, private provider: DecisionProvider) {}

  async run(goal: string, target: string, opts: {
    maxSteps?: number;
    logPath: string;
    onIntervention?: OperatorHandler;
  }): Promise<Capability> {
    const runId = randomUUID();
    const log = new RunLogger(opts.logPath, runId);
    const steps: Step[] = [];
    const bindings = bindingsFromGoal(goal);
    const handoff = new HandoffController(this.surface, log);
    await this.surface.page.goto(target, { waitUntil: "domcontentloaded" });
    await log.event("discovery.started", { goal, target, provider: this.provider.constructor.name });

    const budget = opts.maxSteps ?? 12;
    for (let i = 0; i < budget; i++) {
      if (i > 0 && this.provider instanceof HttpModelProvider) {
        await new Promise(resolve => setTimeout(resolve, 12000));
      }
      const observation = await this.surface.observe();
      await log.event("observation", { observation });
      const decision = await this.provider.decide(goal, observation, steps);
      await log.event("decision", { decision });
      if (decision.done) {
        if (decision.action && decision.action.action) {
          try {
            const trailing = parameterize(normalizeAction(decision.action, `step-${i + 1}`), bindings);
            enforce(defaultPolicy, target, trailing);
            await this.surface.act(trailing, materialize(trailing.value, bindings));
            steps.push(trailing);
            await log.event("action.completed", { stepId: trailing.id, trailing: true });
          } catch (error) {
            await log.event("decision.rejected", { error: String(error), trailing: true });
          }
        }
        const artifact = this.finish(goal, target, steps, decision);
        await log.event("artifact.created", { artifactId: artifact.id });
        return artifact;
      }
      let action: Step;
      try {
        action = normalizeAction(decision.action, `step-${i + 1}`);
      } catch (error) {
        await log.event("decision.rejected", { error: String(error) });
        continue;
      }
      const recorded = parameterize(action, bindings);
      enforce(defaultPolicy, target, recorded);
      await this.surface.act(recorded, materialize(recorded.value, bindings));
      steps.push(recorded);
      await log.event("action.completed", { stepId: recorded.id });
    }

    const request = await handoff.escalate("discovery stopped at max steps", { goal, target, steps: steps.map(s => s.id) });
    if (!opts.onIntervention) throw new Error("discovery stopped at max steps");
    const decision = await opts.onIntervention(request);
    if ("abort" in decision) throw new Error("discovery aborted during handoff");
    await handoff.resume(request.resumeToken, decision.note);
    const observation = await this.surface.observe();
    await log.event("observation", { observation, after: "handoff" });
    const final = await this.provider.decide(goal, observation, steps);
    if (!final.done && steps.length === 0) throw new Error("discovery could not complete after handoff");
    const artifact = this.finish(goal, target, steps, final.done ? final : { done: true, description: goal });
    await log.event("artifact.created", { artifactId: artifact.id, afterHandoff: true });
    return artifact;
  }

  private finish(goal: string, target: string, steps: Step[], decision: Decision): Capability {
    const defaultInputs = { memberId: { type: "string" as const, required: true, sensitive: true, pattern: "^[0-9]{5}$" } };
    const defaultOutputs = { balance: { type: "string" as const, sensitive: true } };
    return CapabilitySchema.parse({
      schemaVersion: "1.0",
      id: `member-balance-${Date.now()}`,
      name: "read-member-savings-balance",
      description: decision.description ?? goal,
      vendor: "legacy-credit-union-demo",
      surface: "web",
      entrypoint: target,
      approval: "draft",
      inputs: this.normalizeInputs(decision.inputs, defaultInputs),
      outputs: this.normalizeOutputs(decision.outputs, defaultOutputs),
      steps,
      checkpoint: decision.checkpoint
        ? { target: normalizeLocator(decision.checkpoint.target) ?? { text: "Member record loaded", fallbacks: [] }, textMatches: decision.checkpoint.textMatches }
        : { target: { text: "Member record loaded", fallbacks: [] } },
      outcomes: [{ code: "MEMBER_NOT_FOUND", target: { text: "Member not found", fallbacks: [] } }],
      tenantOverrides: {}
    });
  }

  private normalizeInputs(raw: Decision["inputs"] | undefined, fallback: Capability["inputs"]): Capability["inputs"] {
    if (!raw || typeof raw !== "object") return fallback;
    const next: Capability["inputs"] = {};
    for (const [key, spec] of Object.entries(raw as Record<string, unknown>)) {
      next[key] = spec && typeof spec === "object" && "type" in spec
        ? spec as Capability["inputs"][string]
        : { type: "string", required: true, sensitive: true };
    }
    return Object.keys(next).length ? next : fallback;
  }

  private normalizeOutputs(raw: Decision["outputs"] | undefined, fallback: Capability["outputs"]): Capability["outputs"] {
    if (!raw || typeof raw !== "object") return fallback;
    const next: Capability["outputs"] = {};
    for (const [key, spec] of Object.entries(raw as Record<string, unknown>)) {
      next[key] = spec && typeof spec === "object" && "type" in spec
        ? spec as Capability["outputs"][string]
        : { type: "string", sensitive: true };
    }
    return Object.keys(next).length ? next : fallback;
  }
}
