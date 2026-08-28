import { randomUUID } from "node:crypto";
import type { Capability, Step } from "./schema.js";
import { CapabilitySchema, StepSchema } from "./schema.js";
import { enforce, defaultPolicy } from "./policy.js";
import { RunLogger } from "./logger.js";
import { WebSurface } from "./surface.js";

type Decision = { action?: Step; done: boolean; checkpoint?: Capability["checkpoint"]; inputs?: Capability["inputs"]; outputs?: Capability["outputs"]; description?: string };
export interface DecisionProvider { decide(goal: string, observation: unknown, history: Step[]): Promise<Decision> }

export class OpenAIDecisionProvider implements DecisionProvider {
  constructor(private key = process.env.OPENAI_API_KEY, private model = process.env.OPENAI_MODEL || "gpt-5-mini") {}
  async decide(goal: string, observation: unknown, history: Step[]): Promise<Decision> {
    if (!this.key) throw new Error("OPENAI_API_KEY is required for live discovery");
    const prompt = `You control a browser using its accessibility snapshot. Complete the goal safely. Return JSON only. One action per turn. Actions: goto, click, fill, select, extract, assert. Target by role+name, label, text, or css. Parameterize user data as {{name}} in recorded values. When complete set done true and provide checkpoint, inputs and outputs.\nGoal: ${goal}\nObservation: ${JSON.stringify(observation)}\nHistory: ${JSON.stringify(history)}`;
    const response = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: this.model, input: prompt, text: { format: { type: "json_object" } } }) });
    if (!response.ok) throw new Error(`model request failed: ${response.status}`);
    const body = await response.json() as { output_text?: string; output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = body.output_text ?? body.output?.flatMap(o => o.content ?? []).map(c => c.text ?? "").join("") ?? "";
    return JSON.parse(text) as Decision;
  }
}

export class DiscoveryAgent {
  constructor(private surface: WebSurface, private provider: DecisionProvider) {}
  async run(goal: string, target: string, opts: { maxSteps?: number; logPath: string }): Promise<Capability> {
    const runId = randomUUID(), log = new RunLogger(opts.logPath, runId), steps: Step[] = [];
    await this.surface.page.goto(target); await log.event("discovery.started", { goal, target });
    for (let i = 0; i < (opts.maxSteps ?? 15); i++) {
      const observation = await this.surface.observe(); await log.event("observation", observation);
      const decision = await this.provider.decide(goal, observation, steps); await log.event("decision", { rationale: "model selected next policy-checked action", decision });
      if (decision.done) {
        const artifact = CapabilitySchema.parse({ schemaVersion: "1.0", id: `member-balance-${Date.now()}`, name: "read-member-savings-balance", description: decision.description ?? goal, vendor: "legacy-credit-union-demo", surface: "web", entrypoint: target, approval: "draft", inputs: decision.inputs ?? {}, outputs: decision.outputs ?? {}, steps, checkpoint: decision.checkpoint, outcomes: [{ code: "MEMBER_NOT_FOUND", target: { text: "Member not found", fallbacks: [] } }], tenantOverrides: {} });
        await log.event("artifact.created", { artifactId: artifact.id }); return artifact;
      }
      const action = StepSchema.parse({ ...decision.action, id: decision.action?.id || `step-${i + 1}` });
      enforce(defaultPolicy, target, action);
      if (action.action === "click") await this.surface.locator(action.target!).first().click();
      else if (action.action === "fill") await this.surface.locator(action.target!).first().fill(action.value?.replace(/\{\{\w+\}\}/, "10001") ?? "");
      else if (action.action === "goto") await this.surface.page.goto(action.value || target);
      else if (action.action === "extract") await this.surface.locator(action.target!).first().textContent();
      else if (action.action === "assert") await this.surface.locator(action.target!).first().waitFor();
      steps.push(action); await log.event("action.completed", { stepId: action.id });
    }
    throw new Error("discovery stopped at max steps");
  }
}
