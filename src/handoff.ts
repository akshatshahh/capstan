import { randomUUID } from "node:crypto";
import type { WebSurface } from "./surface.js";
import type { RunLogger } from "./logger.js";

export class HandoffController {
  private pending?: { requestId: string; resumeToken: string };
  constructor(private surface: WebSurface, private log: RunLogger) {}
  async request(reason: string, context: Record<string, unknown>) {
    this.surface.cedeToOperator(); this.pending = { requestId: randomUUID(), resumeToken: randomUUID() };
    await this.log.event("handoff.started", { ...this.pending, reason, context, owner: "operator" }); return this.pending;
  }
  async resume(token: string, operatorNote: string) {
    if (!this.pending || token !== this.pending.resumeToken) throw new Error("invalid resume token");
    await this.log.event("handoff.operator_action", { operatorNote }); this.surface.resumeAutomation();
    await this.log.event("handoff.completed", { owner: "automation" }); this.pending = undefined;
  }
}
