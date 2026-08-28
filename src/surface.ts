import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { chromium } from "playwright";
import type { Capability, Locator as Target, Step } from "./schema.js";

type Scope = Pick<Page, "getByRole" | "getByLabel" | "getByText" | "locator">;

export class WebSurface {
  browser!: Browser;
  context!: BrowserContext;
  page!: Page;
  private owner: "automation" | "operator" = "automation";

  async open(headless = true) {
    this.browser = await chromium.launch({ headless });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
  }

  async close() {
    await this.browser?.close();
  }

  cedeToOperator() {
    this.owner = "operator";
  }

  resumeAutomation() {
    this.owner = "automation";
  }

  get controlOwner() {
    return this.owner;
  }

  async observe() {
    const frames = [];
    for (const frame of this.page.frames()) {
      const accessibility = await frame.locator("body").ariaSnapshot({ timeout: 2000 }).catch(() => "");
      frames.push({ url: frame.url(), accessibility: accessibility.slice(0, 8000) });
    }
    return { url: this.page.url(), title: await this.page.title(), owner: this.owner, frames };
  }

  async locator(target: Target, override?: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"], stepId?: string, timeoutMs = 5000): Promise<Locator> {
    const resolved = stepId && override?.[stepId] ? override[stepId] : target;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      for (const frame of this.page.frames()) {
        const candidate = this.one(frame, resolved).first();
        if (await candidate.isVisible().catch(() => false)) return candidate;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`LOCATOR_NOT_FOUND: ${JSON.stringify(resolved)}`);
  }

  async act(step: Step, value?: string, outputs: Record<string, unknown> = {}) {
    if (this.owner !== "automation") throw new Error("session is controlled by operator");
    if (step.action === "goto") {
      await this.page.goto(value || this.page.url(), { waitUntil: "domcontentloaded", timeout: step.timeoutMs });
      return;
    }
    const locator = (await this.locator(step.target!, undefined, step.id, step.timeoutMs)).first();
    if (step.action === "click") await locator.click({ timeout: step.timeoutMs });
    if (step.action === "fill") await locator.fill(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "select") await locator.selectOption(value ?? "", { timeout: step.timeoutMs });
    if (step.action === "extract") outputs[step.output!] = (await locator.textContent({ timeout: step.timeoutMs }))?.trim();
    if (step.action === "assert") {
      await locator.waitFor({ state: step.waitFor === "hidden" ? "hidden" : "visible", timeout: step.timeoutMs });
    }
  }

  async operatorClick(name: string) {
    if (this.owner !== "operator") throw new Error("operator is not in control");
    for (const frame of this.page.frames()) {
      const button = frame.getByRole("button", { name });
      if (await button.count()) {
        await button.click();
        return;
      }
    }
    throw new Error(`operator could not find ${name}`);
  }

  async screenshot(path: string) {
    await this.page.screenshot({ path, fullPage: true });
  }

  private one(scope: Scope, target: Target): Locator {
    let primary: Locator;
    if (target.role) primary = scope.getByRole(target.role as never, { name: target.name });
    else if (target.label) primary = scope.getByLabel(target.label);
    else if (target.text) primary = scope.getByText(target.text, { exact: false });
    else primary = scope.locator(target.css!);
    return target.fallbacks.reduce((locator, fallback) => locator.or(
      fallback.kind === "role" ? scope.getByRole(fallback.value as never, { name: fallback.name }) :
      fallback.kind === "label" ? scope.getByLabel(fallback.value) :
      fallback.kind === "text" ? scope.getByText(fallback.value, { exact: false }) :
      scope.locator(fallback.value)
    ), primary);
  }
}
