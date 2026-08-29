import type { Browser, BrowserContext, Frame, Locator, Page } from "playwright";
import { chromium } from "playwright";
import type { Capability, Locator as Target, LocatorHit, OperatorAction, Step, Strategy } from "./schema.js";
import { rankedStrategies } from "./schema.js";

type Scope = Pick<Page, "getByRole" | "getByLabel" | "getByText" | "locator">;

export class WebSurface {
  browser!: Browser;
  context!: BrowserContext;
  page!: Page;
  private owner: "automation" | "operator" = "automation";
  private recording = false;
  private operatorActions: OperatorAction[] = [];

  async open(headless = true) {
    this.browser = await chromium.launch({ headless });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
    await this.page.exposeFunction("__capstanRecord", (action: OperatorAction) => {
      if (this.recording && action?.action) this.operatorActions.push(action);
    }).catch(() => undefined);
    await this.page.addInitScript(() => {
      document.addEventListener("click", event => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        const host = target.closest("button, a, input, [role=button]") as HTMLElement | null;
        const name = (host?.innerText || (host as HTMLInputElement | null)?.value || target.innerText || "").trim();
        (window as unknown as { __capstanRecord?: (action: { action: string; name: string }) => void })
          .__capstanRecord?.({ action: "click", name });
      }, true);
    });
  }

  async close() {
    await this.browser?.close();
  }

  cedeToOperator() {
    this.owner = "operator";
    this.recording = true;
    this.operatorActions = [];
  }

  resumeAutomation() {
    this.recording = false;
    this.owner = "automation";
  }

  takeOperatorActions(): OperatorAction[] {
    this.recording = false;
    return [...this.operatorActions];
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

  async resolve(
    target: Target,
    override?: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"],
    stepId?: string,
    timeoutMs = 5000
  ): Promise<{ locator: Locator; hit: LocatorHit }> {
    const resolved = stepId && override?.[stepId] ? override[stepId] : target;
    const chain = rankedStrategies(resolved);
    const perTry = Math.max(200, Math.floor(timeoutMs / chain.length));
    for (const strategy of chain) {
      const found = await this.findStrategy(strategy, perTry);
      if (found) {
        return {
          locator: found,
          hit: {
            tier: strategy.tier,
            preference: strategy.preference,
            kind: strategy.kind,
            confidence: strategy.confidence
          }
        };
      }
    }
    throw new Error(`LOCATOR_NOT_FOUND: ${JSON.stringify(resolved)}`);
  }

  async locator(
    target: Target,
    override?: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"],
    stepId?: string,
    timeoutMs = 5000
  ): Promise<Locator> {
    return (await this.resolve(target, override, stepId, timeoutMs)).locator;
  }

  async act(step: Step, value?: string, outputs: Record<string, unknown> = {}) {
    if (this.owner !== "automation") throw new Error("session is controlled by operator");
    if (step.action === "goto") {
      await this.page.goto(value || this.page.url(), { waitUntil: "domcontentloaded", timeout: step.timeoutMs });
      const child = this.page.frames().find(frame => frame !== this.page.mainFrame());
      if (child) await child.waitForLoadState("domcontentloaded").catch(() => undefined);
      return;
    }
    const { locator } = await this.resolve(step.target!, undefined, step.id, step.timeoutMs);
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
        return { action: "click" as const, name };
      }
    }
    throw new Error(`operator could not find ${name}`);
  }

  async screenshot(path: string) {
    await this.page.screenshot({ path, fullPage: true });
  }

  private async findStrategy(strategy: Strategy, timeoutMs: number): Promise<Locator | undefined> {
    if (strategy.kind === "box" && strategy.x !== undefined && strategy.y !== undefined) {
      return this.page.locator("body");
    }
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    while (Date.now() <= deadline) {
      let seen = 0;
      for (const frame of this.page.frames()) {
        const candidate = this.one(frame, strategy).first();
        seen += await candidate.count().catch(() => 0);
        if (await candidate.isVisible().catch(() => false)) return candidate;
      }
      if (seen === 0 && Date.now() - started > Math.min(350, timeoutMs)) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }

  async clickBox(strategy: Strategy) {
    if (strategy.x === undefined || strategy.y === undefined) throw new Error("box strategy missing coordinates");
    await this.page.mouse.click(strategy.x, strategy.y);
  }

  private one(scope: Scope | Frame, strategy: Strategy): Locator {
    if (strategy.kind === "role") return scope.getByRole(strategy.value as never, { name: strategy.name });
    if (strategy.kind === "label") return scope.getByLabel(strategy.value);
    if (strategy.kind === "text") return scope.getByText(strategy.value, { exact: false });
    if (strategy.kind === "xpath") return scope.locator(`xpath=${strategy.value}`);
    return scope.locator(strategy.value);
  }
}
