import { URL } from "node:url";
import type { Step } from "./schema.js";

export type Policy = { allowedOrigins: string[]; allowedActions: Step["action"][]; allowIrreversible: boolean };

export const defaultPolicy: Policy = {
  allowedOrigins: ["http://127.0.0.1:4317"],
  allowedActions: ["goto", "click", "fill", "select", "extract", "assert"],
  allowIrreversible: false
};

export function enforce(policy: Policy, entrypoint: string, step: Step): void {
  const origin = new URL(entrypoint).origin;
  if (!policy.allowedOrigins.includes(origin)) throw new Error(`POLICY_BLOCKED: origin ${origin}`);
  if (!policy.allowedActions.includes(step.action)) throw new Error(`POLICY_BLOCKED: action ${step.action}`);
  if (step.risk === "irreversible" && !policy.allowIrreversible) throw new Error("POLICY_BLOCKED: irreversible action requires approval");
}

const sensitiveKey = /pass(word)?|token|secret|ssn|account|member.?id/i;
export function redact(value: unknown, key = ""): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map(v => redact(v));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  if (typeof value === "string") return value.replace(/\b\d{6,}\b/g, "[REDACTED]");
  return value;
}
