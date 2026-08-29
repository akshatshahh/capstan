import { URL } from "node:url";
import type { Step } from "./schema.js";

export type Policy = {
  allowedOrigins: string[];
  allowedActions: Step["action"][];
  allowIrreversible: boolean;
};

export const defaultPolicy: Policy = {
  allowedOrigins: ["http://127.0.0.1:4317", "http://localhost:4317"],
  allowedActions: ["goto", "click", "fill", "select", "extract", "assert"],
  allowIrreversible: false
};

function extraOrigins(): string[] {
  const found: string[] = [];
  for (const raw of [process.env.TARGET_URL, process.env.ALLOWED_ORIGINS]) {
    if (!raw) continue;
    for (const piece of raw.split(",")) {
      try { found.push(new URL(piece.trim()).origin); } catch { /* ignore */ }
    }
  }
  return found;
}

export function enforce(policy: Policy, entrypoint: string, step: Step): void {
  const origin = new URL(entrypoint).origin;
  const allowed = new Set([...policy.allowedOrigins, ...extraOrigins()]);
  if (!allowed.has(origin)) throw new Error(`POLICY_BLOCKED: origin ${origin}`);
  if (!policy.allowedActions.includes(step.action)) throw new Error(`POLICY_BLOCKED: action ${step.action}`);
  if (step.risk === "irreversible" && !policy.allowIrreversible) {
    throw new Error("POLICY_BLOCKED: irreversible action requires approval");
  }
}

const sensitiveKey = /pass(word)?|token|secret|ssn|account|member|balance|card|cvv|\bpin\b|session/i;

export function redact(value: unknown, key = ""): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map(item => redact(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  if (typeof value === "string") {
    return value
      .replace(/\b\d{5}\b/g, "[REDACTED]")
      .replace(/\b\d{8,12}\b/g, "[REDACTED]")
      .replace(/\$[\d,]+(?:\.\d{2})?/g, "[REDACTED]");
  }
  return value;
}
