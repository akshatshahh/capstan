import { mkdir, writeFile, unlink, copyFile, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createTarget } from "./target/server.js";
import { WebSurface } from "./surface.js";
import { ReplayEngine } from "./replay.js";
import { DiscoveryAgent, HttpModelProvider, ScriptedDecisionProvider } from "./discovery.js";
import { CapabilitySchema } from "./schema.js";
import { loadEnv, modelApiKey } from "./env.js";

loadEnv();

const artifact = CapabilitySchema.parse(JSON.parse(readFileSync("artifacts/member-balance.json", "utf8")));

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
  try {
    await resetLog("evidence/replay-success.jsonl");
    await resetLog("evidence/replay-not-found.jsonl");
    await resetLog("evidence/replay-handoff.jsonl");
    const success = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, { logPath: "evidence/replay-success.jsonl" });
    const missing = await new ReplayEngine(surface).run(artifact, { memberId: "99999" }, { logPath: "evidence/replay-not-found.jsonl" });
    await surface.page.goto(`${url}/?arm-notice=1`);
    const handed = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, {
      logPath: "evidence/replay-handoff.jsonl",
      onIntervention: async request => {
        await surface.operatorClick("Continue");
        return { note: `dismissed overnight-posting notice (${request.requestId})` };
      }
    });
    const shots = (await readdir("evidence/runtime").catch(() => [])).filter(name => name.endsWith(".png"));
    if (shots[0]) await copyFile(`evidence/runtime/${shots[0]}`, "evidence/handoff.png");
    return { success, missing, handed };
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
      { done: false, action: { id: "enter-member-id", action: "fill", target: { label: "Member number", fallbacks: [{ kind: "css", value: "input[name=id]" }] }, value: "{{memberId}}", timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: false, action: { id: "submit-search", action: "click", target: { role: "button", name: "Find member", fallbacks: [{ kind: "text", value: "Find member" }] }, timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: false, action: { id: "read-balance", action: "extract", target: { label: "Current savings balance", fallbacks: [{ kind: "css", value: ".balance" }] }, output: "balance", timeoutMs: 5000, retry: { attempts: 2, delayMs: 250 }, risk: "read" } },
      { done: true, description: "Look up a member and return the current savings balance.", checkpoint: { target: { text: "Member record loaded", fallbacks: [] } } }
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
  success: results.replay.success.status,
  notFound: results.replay.missing.status,
  handoff: results.replay.handed.status,
  discovered: results.discoveredId,
  approval: results.approval
}, null, 2));

if (results.replay.success.status !== "success" || results.replay.missing.status !== "business_outcome" || results.replay.handed.status !== "success") {
  process.exitCode = 2;
}
