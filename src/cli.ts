import { createInterface } from "node:readline";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { loadEnv, modelApiKey } from "./env.js";
import { WebSurface } from "./surface.js";
import { ReplayEngine } from "./replay.js";
import { DiscoveryAgent, HttpModelProvider } from "./discovery.js";
import { CapabilitySchema } from "./schema.js";
import type { InterventionRequest, OperatorAction } from "./schema.js";

loadEnv();

const [command, ...args] = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name: string) => args.includes(`--${name}`);

async function promptOperator(request: InterventionRequest): Promise<{ note: string; actions: OperatorAction[] }> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  process.stdout.write(`Automation paused on the live browser session (same context, owner=operator).\nReason: ${request.reason}\nEvidence: ${request.evidence ?? "(none)"}\nComplete the blocking step in the open window, then press Enter.\nOperator note: `);
  const note = await new Promise<string>(resolve => rl.question("", answer => resolve(answer)));
  rl.close();
  return { note: note || "operator resumed", actions: surface.takeOperatorActions() };
}

const surface = new WebSurface();
try {
  if (command === "replay") {
    const artifactPath = option("artifact", "artifacts/member-balance.json")!;
    const inputs = JSON.parse(option("inputs", "{}")!);
    await surface.open(!flag("headed"));
    const artifact = CapabilitySchema.parse(JSON.parse(await readFile(artifactPath, "utf8")));
    const result = await new ReplayEngine(surface).run(artifact, inputs, {
      logPath: option("log", "evidence/runtime/replay.jsonl")!,
      tenant: option("tenant"),
      onIntervention: flag("handoff") ? promptOperator : undefined
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "success" || result.status === "business_outcome" || result.status === "recovered" ? 0 : 2;
  } else if (command === "discover") {
    const goal = option("goal");
    if (!goal) throw new Error("--goal is required");
    if (!modelApiKey()) throw new Error("MODEL_API_KEY is required for live discovery");
    const target = option("target", process.env.TARGET_URL || "http://127.0.0.1:4317")!;
    await surface.open(!flag("headed"));
    const artifact = await new DiscoveryAgent(surface, new HttpModelProvider()).run(goal, target, {
      logPath: option("log", "evidence/runtime/discovery.jsonl")!,
      onIntervention: flag("handoff") ? promptOperator : undefined
    });
    const out = option("out", "artifacts/runtime/discovered.json")!;
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(artifact, null, 2));
    console.log(`Saved ${out}`);
  } else {
    throw new Error("Usage: npm start -- <discover|replay> [options]");
  }
} finally {
  await surface.close();
}
