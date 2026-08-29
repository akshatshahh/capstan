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

function events(path: string) {
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { type: string; [key: string]: unknown });
}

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
  it("returns declared outputs and logs which locator tier hit", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, { logPath: "evidence/runtime/test-success.jsonl" });
    expect(result.kind).toBe("success");
    if (result.kind === "success") expect(result.outputs.balance).toBe("$4,812.37");
    const hits = events("evidence/runtime/test-success.jsonl").filter(row => row.type === "locator.resolved");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some(row => row.tier === "fallback" || row.tier === "last_resort")).toBe(true);
    expect(hits.every(row => typeof row.preference === "number" && typeof row.confidence === "number")).toBe(true);
  });

  it("classifies not-found as an expected outcome", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "99999" }, { logPath: "evidence/runtime/test-not-found.jsonl" });
    expect(result.kind).toBe("expected_outcome");
    if (result.kind === "expected_outcome") expect(result.code).toBe("MEMBER_NOT_FOUND");
  });

  it("dismisses a declared interstitial as a recoverable condition", async () => {
    await surface.page.goto("http://127.0.0.1:4317/?arm-banner=1");
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, { logPath: "evidence/runtime/test-recovered.jsonl" });
    expect(result.kind).toBe("recoverable");
    if (result.kind === "recoverable") {
      expect(result.code).toBe("MAINTENANCE_BANNER");
      expect(result.recovery).toBe("dismiss_interstitial");
      expect(result.outputs.balance).toBe("$4,812.37");
    }
  });

  it("surfaces a hard failure with expected/observed state and a screenshot", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "00000" }, { logPath: "evidence/runtime/test-hard-failure.jsonl" });
    expect(result.kind).toBe("hard_failure");
    if (result.kind === "hard_failure") {
      expect(result.code).toBe("APPLICATION_ERROR");
      expect(result.observed).toBe("CORE_UNAVAILABLE");
      expect(result.expected).toBe("declared success checkpoint");
      expect(typeof result.stepIndex).toBe("number");
      expect(result.evidence).toMatch(/\.png$/);
    }
  });

  it("replays the same artifact against the Harbor tenant via overrides", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, {
      logPath: "evidence/runtime/test-harbor.jsonl",
      tenant: "harbor"
    });
    expect(result.kind).toBe("success");
    if (result.kind === "success") expect(result.outputs.balance).toBe("$2,190.04");
  });

  it("rejects malformed input before touching the UI", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "abc" }, { logPath: "evidence/runtime/test-invalid.jsonl" });
    expect(result.kind).toBe("hard_failure");
    if (result.kind === "hard_failure") expect(result.code).toBe("INVALID_INPUT");
  });

  it("blocks irreversible actions using the step risk field", async () => {
    const risky = {
      ...artifact,
      steps: [...artifact.steps, {
        id: "close-membership",
        action: "click" as const,
        target: {
          primary: { kind: "text" as const, value: "Close membership", confidence: 0.8 },
          fallbacks: [{ kind: "css" as const, value: "form[action='/member/close'] button", confidence: 0.5 }]
        },
        timeoutMs: 5000,
        retry: { attempts: 1, delayMs: 0 },
        risk: "irreversible" as const
      }]
    };
    const result = await new ReplayEngine(surface, defaultPolicy).run(risky, { memberId: "10001" }, { logPath: "evidence/runtime/test-policy.jsonl" });
    expect(result.kind).toBe("hard_failure");
    if (result.kind === "hard_failure") expect(result.code).toBe("POLICY_BLOCKED");
  });
});

describe("same-session handoff", () => {
  it("lets an operator clear a blocking notice and then resumes", async () => {
    await surface.page.goto("http://127.0.0.1:4317/?arm-notice=1");
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, {
      logPath: "evidence/runtime/test-handoff.jsonl",
      onIntervention: async () => {
        expect(surface.controlOwner).toBe("operator");
        const action = await surface.operatorClick("Continue");
        return { note: "dismissed overnight posting notice", actions: [action] };
      }
    });
    expect(result.kind).toBe("success");
    if (result.kind === "success") expect(result.outputs.balance).toBe("$4,812.37");
    expect(surface.controlOwner).toBe("automation");
    const rows = events("evidence/runtime/test-handoff.jsonl");
    expect(rows.some(row => row.type === "handoff.started" && row.sameBrowserContext === true)).toBe(true);
    expect(rows.some(row => row.type === "handoff.operator_action" && row.sameBrowserContext === true)).toBe(true);
  });
});

describe("discovery", () => {
  it("records a parameterized capability from a scripted run", async () => {
    const provider = new ScriptedDecisionProvider([
      {
        done: false,
        action: {
          id: "enter-member-id",
          action: "fill",
          target: {
            primary: { kind: "label", value: "Member number", confidence: 0.95 },
            fallbacks: [{ kind: "css", value: "input[name=id]", confidence: 0.7 }]
          },
          value: "10001",
          timeoutMs: 5000,
          retry: { attempts: 2, delayMs: 250 },
          risk: "safe"
        }
      },
      {
        done: false,
        action: {
          id: "submit-search",
          action: "click",
          target: {
            primary: { kind: "role", value: "button", name: "Find member", confidence: 0.95 },
            fallbacks: [{ kind: "text", value: "Find member", confidence: 0.65 }]
          },
          timeoutMs: 5000,
          retry: { attempts: 2, delayMs: 250 },
          risk: "safe"
        }
      },
      {
        done: false,
        action: {
          id: "read-balance",
          action: "extract",
          target: {
            primary: { kind: "label", value: "Current savings balance", confidence: 0.95 },
            fallbacks: [{ kind: "css", value: ".q-bal", confidence: 0.6 }]
          },
          output: "balance",
          timeoutMs: 5000,
          retry: { attempts: 2, delayMs: 250 },
          risk: "safe"
        }
      },
      {
        done: true,
        checkpoint: {
          target: {
            primary: { kind: "text", value: "Member record loaded", confidence: 0.9 },
            fallbacks: [{ kind: "css", value: ".done-mark", confidence: 0.5 }]
          }
        }
      }
    ]);
    const discovered = await new DiscoveryAgent(surface, provider).run(
      "Look up member 10001 and return the current savings balance",
      "http://127.0.0.1:4317",
      { logPath: "evidence/runtime/test-discovery.jsonl" }
    );
    expect(discovered.approval).toBe("draft");
    expect(discovered.schemaVersion).toBe("1.1");
    expect(discovered.steps.find(step => step.action === "fill")?.value).toBe("{{memberId}}");
    expect(discovered.steps.some(step => step.action === "extract" && step.output === "balance")).toBe(true);
    expect(discovered.steps.filter(step => step.target).every(step => step.target && step.target.fallbacks.length >= 1)).toBe(true);
  });
});
