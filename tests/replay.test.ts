import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import { createTarget } from "../src/target/server.js";
import { WebSurface } from "../src/surface.js";
import { ReplayEngine } from "../src/replay.js";
import { CapabilitySchema } from "../src/schema.js";

let server: Server; let surface: WebSurface;
const artifact = CapabilitySchema.parse(JSON.parse(readFileSync("artifacts/member-balance.json", "utf8")));
beforeAll(async () => { await new Promise<void>((resolve, reject) => { server = createTarget().listen(4317, "127.0.0.1", error => error ? reject(error) : resolve()); }); surface = new WebSurface(); await surface.open(); });
afterAll(async () => { await surface.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
describe("deterministic replay", () => {
  it("returns declared outputs", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "10001" }, { logPath: "evidence/runtime/test-success.jsonl" });
    expect(result.status).toBe("success"); if (result.status === "success") expect(result.outputs.balance).toBe("$4,812.37");
  });
  it("classifies not-found as a business outcome", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "99999" }, { logPath: "evidence/runtime/test-not-found.jsonl" });
    expect(result.status).toBe("business_outcome"); if (result.status === "business_outcome") expect(result.code).toBe("MEMBER_NOT_FOUND");
  });
  it("rejects malformed input before touching the UI", async () => {
    const result = await new ReplayEngine(surface).run(artifact, { memberId: "abc" }, { logPath: "evidence/runtime/test-invalid.jsonl" });
    expect(result.status).toBe("failure");
  });
});
