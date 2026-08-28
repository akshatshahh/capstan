import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { redact } from "./policy.js";

export class RunLogger {
  constructor(public readonly path: string, public readonly runId: string) {}

  async event(type: string, data: Record<string, unknown> = {}) {
    await mkdir(dirname(this.path), { recursive: true });
    const row = {
      timestamp: new Date().toISOString(),
      runId: this.runId,
      type,
      ...(redact(data) as Record<string, unknown>)
    };
    await appendFile(this.path, JSON.stringify(row) + "\n");
  }
}
