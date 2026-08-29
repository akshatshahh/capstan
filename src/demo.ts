import { mkdir, writeFile, unlink, copyFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createTarget } from "./target/server.js";
import { WebSurface } from "./surface.js";
import { ReplayEngine } from "./replay.js";
import { DiscoveryAgent, HttpModelProvider, ScriptedDecisionProvider } from "./discovery.js";
import { CapabilitySchema } from "./schema.js";
import { loadEnv, modelApiKey } from "./env.js";
import type { Decision } from "./discovery.js";

loadEnv();

const artifact = CapabilitySchema.parse(JSON.parse(readFileSync("artifacts/member-balance.json", "utf8")));

const fillStep: Decision["action"] = {
  id: "enter-member-id",
  action: "fill",
  target: {
    primary: { kind: "label", value: "Member number", confidence: 0.95 },
    fallbacks: [{ kind: "css", value: "input[name=id]", confidence: 0.7 }]
  },
  value: "{{memberId}}",
  timeoutMs: 5000,
  retry: { attempts: 2, delayMs: 250 },
  risk: "safe"
};

const clickStep: Decision["action"] = {
  id: "submit-search",
  action: "click",
  target: {
    primary: { kind: "role", value: "button", name: "Find member", confidence: 0.95 },
    fallbacks: [{ kind: "text", value: "Find member", confidence: 0.65 }]
  },
  timeoutMs: 5000,
  retry: { attempts: 2, delayMs: 250 },
  risk: "safe"
};

const extractStep: Decision["action"] = {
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
};

async function resetLog(path: string) {
  await unlink(path).catch(() => undefined);
}

async function withTarget<T>(fn: (url: string) => Promise<T>): Promise<T> {
  const server = createTarget().listen(4317, "127.0.0.1");
  await new Promise<void>((resolve, reject) => server.once("listening", () => resolve()).once("error", reject));
  try {
    return await fn("http://127.0.0.1:4317");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function replayDemo(url: string) {
  const surface = new WebSurface();
  await surface.open();
  const engine = new ReplayEngine(surface);
  try {
    await resetLog("evidence/replay-success.jsonl");
    await resetLog("evidence/replay-not-found.jsonl");
    await resetLog("evidence/replay-recovered.jsonl");
    await resetLog("evidence/replay-hard-failure.jsonl");
    await resetLog("evidence/replay-harbor.jsonl");
    await resetLog("evidence/replay-handoff.jsonl");

    await surface.context.clearCookies();
    const success = await engine.run(artifact, { memberId: "10001" }, { logPath: "evidence/replay-success.jsonl" });

    await surface.context.clearCookies();
    const missing = await engine.run(artifact, { memberId: "99999" }, { logPath: "evidence/replay-not-found.jsonl" });

    await surface.context.clearCookies();
    await surface.page.goto(`${url}/?arm-banner=1`);
    const recovered = await engine.run(artifact, { memberId: "10001" }, { logPath: "evidence/replay-recovered.jsonl" });

    await surface.context.clearCookies();
    const failed = await engine.run(artifact, { memberId: "00000" }, { logPath: "evidence/replay-hard-failure.jsonl" });

    await surface.context.clearCookies();
    const harbor = await engine.run(artifact, { memberId: "10001" }, { logPath: "evidence/replay-harbor.jsonl", tenant: "harbor" });

    let handoffEvidence: string | undefined;
    await surface.context.clearCookies();
    await surface.page.goto(`${url}/?arm-notice=1`);
    const handed = await engine.run(artifact, { memberId: "10001" }, {
      logPath: "evidence/replay-handoff.jsonl",
      onIntervention: async request => {
        handoffEvidence = request.evidence;
        const action = await surface.operatorClick("Continue");
        return { note: `dismissed overnight-posting notice (${request.requestId})`, actions: [action] };
      }
    });
    if (handoffEvidence) await copyFile(handoffEvidence, "evidence/handoff.png");
    return { success, missing, recovered, failed, harbor, handed };
  } finally {
    await surface.close();
  }
}

async function discoveryDemo(url: string) {
  const surface = new WebSurface();
  await surface.open();
  try {
    await resetLog("evidence/discovery.jsonl");
    const scripted = new ScriptedDecisionProvider([
      { done: false, action: fillStep },
      { done: false, action: clickStep },
      { done: false, action: extractStep },
      {
        done: true,
        description: "Look up a member and return the current savings balance.",
        checkpoint: {
          target: {
            primary: { kind: "text", value: "Member record loaded", confidence: 0.9 },
            fallbacks: [{ kind: "css", value: ".done-mark", confidence: 0.5 }]
          }
        }
      }
    ]);
    let discovered;
    try {
      if (!modelApiKey()) throw new Error("MODEL_API_KEY is not set");
      discovered = await new DiscoveryAgent(surface, new HttpModelProvider()).run(
        "Look up member 10001 and return the current savings balance",
        url,
        { logPath: "evidence/discovery.jsonl" }
      );
    } catch (error) {
      console.error(`Live discovery unavailable (${String(error)}); recording a local discovery run instead.`);
      await resetLog("evidence/discovery.jsonl");
      discovered = await new DiscoveryAgent(surface, scripted).run(
        "Look up member 10001 and return the current savings balance",
        url,
        { logPath: "evidence/discovery.jsonl" }
      );
    }
    await mkdir("artifacts/runtime", { recursive: true });
    await writeFile("artifacts/runtime/discovered.json", JSON.stringify(discovered, null, 2));
    return discovered;
  } finally {
    await surface.close();
  }
}

const results = await withTarget(async url => {
  const replay = await replayDemo(url);
  const discovered = await discoveryDemo(url);
  return { replay, discoveredId: discovered.id, approval: discovered.approval };
});

console.log(JSON.stringify({
  success: results.replay.success.kind,
  notFound: results.replay.missing.kind,
  recovered: results.replay.recovered.kind,
  hardFailure: results.replay.failed.kind,
  harbor: results.replay.harbor.kind,
  handoff: results.replay.handed.status,
  discovered: results.discoveredId,
  approval: results.approval
}, null, 2));

const replay = results.replay;
if (
  replay.success.kind !== "success"
  || replay.missing.kind !== "expected_outcome"
  || replay.recovered.kind !== "recoverable"
  || replay.failed.kind !== "hard_failure"
  || replay.harbor.kind !== "success"
  || replay.handed.status !== "success"
) {
  process.exitCode = 2;
}
