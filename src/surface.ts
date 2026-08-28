import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { chromium } from "playwright";
import type { Capability, Step } from "./schema.js";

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
  async close() { await this.browser?.close(); }
  cedeToOperator() { this.owner = "operator"; }
  resumeAutomation() { this.owner = "automation"; }
  get controlOwner() { return this.owner; }
  async observe() {
    const snapshot = await this.page.locator("body").ariaSnapshot({ timeout: 3000 }).catch(() => "");
    return { url: this.page.url(), title: await this.page.title(), accessibility: snapshot.slice(0, 12000) };
  }
  locator(target: NonNullable<Step["target"]>, override?: NonNullable<Capability["tenantOverrides"][string]>["locatorOverrides"], stepId?: string): Locator {
    const t = stepId && override?.[stepId] ? override[stepId] : target;
    let primary: Locator;
    if (t.role) primary = this.page.getByRole(t.role as never, { name: t.name });
    else if (t.label) primary = this.page.getByLabel(t.label);
    else if (t.text) primary = this.page.getByText(t.text, { exact: false });
    else primary = this.page.locator(t.css!);
    return t.fallbacks.reduce((locator, fallback) => locator.or(
      fallback.kind === "role" ? this.page.getByRole(fallback.value as never) :
      fallback.kind === "label" ? this.page.getByLabel(fallback.value) :
      fallback.kind === "text" ? this.page.getByText(fallback.value, { exact: false }) :
      this.page.locator(fallback.value)
    ), primary);
  }
  async screenshot(path: string) { await this.page.screenshot({ path, fullPage: true }); }
}
