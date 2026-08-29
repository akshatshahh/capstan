import { randomUUID } from "node:crypto";
import type { Capability, Locator, Step, Strategy } from "./schema.js";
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
Shape: {"done":boolean,"action":{"action":"goto|click|fill|select|extract|assert","target":{"primary":{"kind":"role|label|text|css|xpath","value":"","name":"","confidence":0.9},"fallbacks":[{"kind":"css","value":"","confidence":0.5}]},"value":"","output":"","risk":"safe"},"checkpoint":{"target":{"primary":{"kind":"text","value":""},"fallbacks":[]},"textMatches":""},"inputs":{},"outputs":{},"description":""}
Rules:
- Every target needs a primary strategy plus at least one fallback.
- Prefer role+name or label as primary. CSS or XPath next. Never use a bounding box unless nothing else exists.
- Parameterize user-supplied data as {{memberId}} in recorded fill values.
- Never record passwords or full account numbers.
- Risk is safe, reversible, or irreversible. Lookups are safe.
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

const LOCATOR_KINDS = new Set(["role", "label", "text", "css", "xpath", "box"]);

function asStrategy(raw: unknown, fallbackKind: Strategy["kind"] = "text"): Strategy | undefined {
  if (typeof raw === "string" && raw) return { kind: fallbackKind, value: raw, confidence: 0.5 };
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Record<string, unknown>;
  const kindRaw = String(item.kind ?? item.type ?? fallbackKind);
  const kind = (LOCATOR_KINDS.has(kindRaw) ? kindRaw
    : /id|selector|css/i.test(kindRaw) ? "css"
    : /xpath/i.test(kindRaw) ? "xpath"
    : /label|placeholder/i.test(kindRaw) ? "label"
    : "text") as Strategy["kind"];
  const value = String(item.value ?? item.name ?? item.selector ?? item.css ?? item.text ?? item.label ?? "");
  if (!value && kind !== "box") return undefined;
  return {
    kind,
    value: value || kind,
    name: typeof item.name === "string" ? item.name : undefined,
    confidence: typeof item.confidence === "number" ? item.confidence : 0.6,
    x: typeof item.x === "number" ? item.x : undefined,
    y: typeof item.y === "number" ? item.y : undefined
  };
}

function normalizeLocator(raw: unknown): Locator | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const loc = raw as Record<string, unknown>;
  const listed = (Array.isArray(loc.fallbacks) ? loc.fallbacks : [])
    .map(item => asStrategy(item))
    .filter((item): item is Strategy => Boolean(item));

  let primary = loc.primary && typeof loc.primary === "object" ? asStrategy(loc.primary) : undefined;
  if (!primary && loc.role) primary = { kind: "role", value: String(loc.role), name: loc.name ? String(loc.name) : undefined, confidence: 0.9 };
  if (!primary && loc.label) primary = { kind: "label", value: String(loc.label), confidence: 0.9 };
  if (!primary && loc.text) primary = { kind: "text", value: String(loc.text), confidence: 0.8 };
  if (!primary && (loc.css || loc.selector)) primary = { kind: "css", value: String(loc.css ?? loc.selector), confidence: 0.6 };
  if (!primary && listed.length) primary = listed.shift();
  if (!primary) return undefined;
  const fallbacks = listed.length ? listed : [{ kind: "xpath" as const, value: "//body", confidence: 0.05 }];
  return { primary, fallbacks };
}

function normalizeRisk(raw: unknown): Step["risk"] {
  if (raw === "irreversible" || raw === "reversible" || raw === "safe") return raw;
  return "safe";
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
    risk: normalizeRisk(action.risk)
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
    const child = this.surface.page.frames().find(frame => frame !== this.surface.page.mainFrame());
    if (child) await child.waitForLoadState("domcontentloaded").catch(() => undefined);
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
    await handoff.resume(request.resumeToken, decision.note, decision.actions ?? this.surface.takeOperatorActions());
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
    const checkpointTarget = decision.checkpoint
      ? normalizeLocator(decision.checkpoint.target)
      : undefined;
    return CapabilitySchema.parse({
      schemaVersion: "1.1",
      id: `member-balance-${Date.now()}`,
      name: "read-member-savings-balance",
      description: decision.description ?? goal,
      vendor: "legacy-credit-union-demo",
      surface: "web",
      entrypoint: target,
      routeTemplates: {
        search: "{{entrypoint}}",
        member: "/member?id=:memberId"
      },
      approval: "draft",
      inputs: this.normalizeInputs(decision.inputs, defaultInputs),
      outputs: this.normalizeOutputs(decision.outputs, defaultOutputs),
      steps,
      checkpoint: {
        target: checkpointTarget ?? {
          primary: { kind: "text", value: "Member record loaded", confidence: 0.9 },
          fallbacks: [{ kind: "css", value: ".done-mark", confidence: 0.5 }]
        },
        textMatches: decision.checkpoint?.textMatches ?? "Member record loaded"
      },
      outcomes: [{
        code: "MEMBER_NOT_FOUND",
        target: {
          primary: { kind: "text", value: "Member not found", confidence: 0.9 },
          fallbacks: [{ kind: "css", value: "[role=alert]", confidence: 0.5 }]
        },
        textMatches: "Member not found"
      }],
      recoveries: [],
      faults: [],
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
