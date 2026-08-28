import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import { createTarget } from "../src/target/server.js";
import { WebSurface } from "../src/surface.js";
import { ReplayEngine } from "../src/replay.js";
import { DiscoveryAgent, ScriptedDecisionProvider } from "../src/discovery.js";
import { CapabilitySchema } from "../src/schema.js";
import { defaultPolicy } from "../src/policy.js";

let server: Server;
let surface: WebSurface;
const artifact = CapabilitySchema.parse(JSON.parse(readFileSync("artifacts/member-balance.json", "utf8")));

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server = createTarget().listen(4317, "127.0.0.1", error => error ? reject(error) : resolve());
  });
  surface = new WebSurface();
  await surface.open();
});

beforeEach(async () => {
  await surface.context.clearCookies();
  surface.resumeAutomation();
});

afterAll(async () => {
  await surface.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe("deterministic replay", () => {
  it("returns declared outputs", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, { logPath: "evidence/runtime/test-success.jsonl" });
    expect(result.status).toBe("success");
    if (result.status === "success") expect(result.outputs.balance).toBe("$4,812.37");
  });

  it("classifies not-found as a business outcome", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "99999" }, { logPath: "evidence/runtime/test-not-found.jsonl" });
    expect(result.status).toBe("business_outcome");
    if (result.status === "business_outcome") expect(result.code).toBe("MEMBER_NOT_FOUND");
  });

  it("rejects malformed input before touching the UI", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "abc" }, { logPath: "evidence/runtime/test-invalid.jsonl" });
    expect(result.status).toBe("failure");
    if (result.status === "failure") expect(result.code).toBe("INVALID_INPUT");
  });

  it("blocks irreversible actions", async () => {
    const risky = {
      ...artifact,
      steps: [...artifact.steps, {
        id: "close-membership",
        action: "click" as const,
        target: { text: "Close membership", fallbacks: [] },
        timeoutMs: 5000,
        retry: { attempts: 1, delayMs: 0 },
        risk: "irreversible" as const
      }]
    };
    const result = await new ReplayEngine(surface, defaultPolicy).run(risky, { memberId: "10001" }, { logPath: "evidence/runtime/test-policy.jsonl" });
    expect(result.status).toBe("failure");
    if (result.status === "failure") expect(result.code).toBe("POLICY_BLOCKED");
  });
});

describe("same-session handoff", () => {
  it("lets an operator clear a blocking notice and then resumes", async () => {
    await surface.page.goto("http://127.0.0.1:4317/?arm-notice=1");
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, {
      logPath: "evidence/runtime/test-handoff.jsonl",
      onIntervention: async () => {
        expect(surface.controlOwner).toBe("operator");
        await surface.operatorClick("Continue");
        return { note: "dismissed overnight posting notice" };
      }
    });
    expect(result.status).toBe("success");
    if (result.status === "success") expect(result.outputs.balance).toBe("$4,812.37");
    expect(surface.controlOwner).toBe("automation");
  });
});

describe("discovery", () => {
  it("records a parameterized capability from a scripted run", async () => {
    const provider = new ScriptedDecisionProvider([
      { done: false, action: { id: "enter-member-id", action: "fill", target: { label: "Member number", fallbacks: [{ kind: "css", value: "input[name=id]" }] }, value: "10001", timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: false, action: { id: "submit-search", action: "click", target: { role: "button", name: "Find member", fallbacks: [{ kind: "text", value: "Find member" }] }, timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: false, action: { id: "read-balance", action: "extract", target: { label: "Current savings balance", fallbacks: [{ kind: "css", value: ".balance" }] }, output: "balance", timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: true, checkpoint: { target: { text: "Member record loaded", fallbacks: [] } } }
    ]);
    const discovered = await new DiscoveryAgent(surface, provider).run(
      "Look up member 10001 and return the current savings balance",
      "http://127.0.0.1:4317",
      { logPath: "evidence/runtime/test-discovery.jsonl" }
    );
    expect(discovered.approval).toBe("draft");
    expect(discovered.steps.find(step => step.action === "fill")?.value).toBe("{{memberId}}");
    expect(discovered.steps.some(step => step.action === "extract" && step.output === "balance")).toBe(true);
  });
});
