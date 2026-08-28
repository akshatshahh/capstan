import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { WebSurface } from "./surface.js";
import { ReplayEngine } from "./replay.js";
import { DiscoveryAgent, OpenAIDecisionProvider } from "./discovery.js";
import { CapabilitySchema } from "./schema.js";

const [command, ...args] = process.argv.slice(2);
const option = (name: string, fallback?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const surface = new WebSurface();
try {
  if (command === "replay") {
    const artifactPath = option("artifact", "artifacts/member-balance.json")!;
    const inputs = JSON.parse(option("inputs", "{}")!);
    await surface.open(option("headed") !== "true");
    const artifact = CapabilitySchema.parse(JSON.parse(await readFile(artifactPath, "utf8")));
    const result = await new ReplayEngine(surface).run(artifact, inputs, { logPath: option("log", "evidence/runtime/replay.jsonl")! });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "success" || result.status === "business_outcome" ? 0 : 2;
  } else if (command === "discover") {
    const goal = option("goal"); if (!goal) throw new Error("--goal is required");
    const target = option("target", process.env.TARGET_URL || "http://127.0.0.1:4317")!;
    await surface.open(option("headed") !== "true");
    const artifact = await new DiscoveryAgent(surface, new OpenAIDecisionProvider()).run(goal, target, { logPath: option("log", "evidence/runtime/discovery.jsonl")! });
    const out = option("out", "artifacts/runtime/discovered.json")!; await mkdir(dirname(out), { recursive: true }); await writeFile(out, JSON.stringify(artifact, null, 2));
    console.log(`Saved ${out}`);
  } else throw new Error("Usage: npm start -- <discover|replay> [options]");
} finally { await surface.close(); }
