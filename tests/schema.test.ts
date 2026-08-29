import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CapabilitySchema } from "../src/schema.js";
import { redact } from "../src/policy.js";

describe("capability contract", () => {
  it("validates the checked-in artifact", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    const parsed = CapabilitySchema.parse(artifact);
    expect(parsed.schemaVersion).toBe("1.1");
    expect(parsed.steps).toHaveLength(4);
    expect(parsed.steps.every(step => step.risk === "safe" || step.risk === "reversible" || step.risk === "irreversible")).toBe(true);
    expect(parsed.steps.filter(step => step.target).every(step => step.target && step.target.fallbacks.length >= 1)).toBe(true);
    expect(parsed.routeTemplates.member).toBe("/member?id=:memberId");
    expect(parsed.tenantOverrides.harbor.entrypoint).toContain("/harbor");
  });

  it("rejects locators without a primary strategy", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    artifact.steps[1].target = { fallbacks: [{ kind: "css", value: "input" }] };
    expect(CapabilitySchema.safeParse(artifact).success).toBe(false);
  });

  it("rejects locators without at least one fallback", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    artifact.steps[1].target = { primary: { kind: "label", value: "Member number" }, fallbacks: [] };
    expect(CapabilitySchema.safeParse(artifact).success).toBe(false);
  });

  it("rejects schema 1.0 artifacts", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    artifact.schemaVersion = "1.0";
    expect(CapabilitySchema.safeParse(artifact).success).toBe(false);
  });

  it("redacts sensitive keys and long identifiers", () => {
    expect(redact({ memberId: "10001", note: "account 123456789" })).toEqual({ memberId: "[REDACTED]", note: "account [REDACTED]" });
  });
});
