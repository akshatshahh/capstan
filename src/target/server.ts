import express, { type Request, type Response } from "express";

const css = `body{font:16px Georgia,serif;background:#e8e3d8;margin:0}
.bar{background:#18324a;color:#fff;padding:12px 16px;letter-spacing:.03em}
table{margin:28px auto;background:#fff;border:1px solid #6d6a62;border-collapse:collapse}
td,th{padding:10px 14px;border:1px solid #8a867c;text-align:left}
button,input[type=submit]{padding:7px 18px}
.notice{color:#8b1d1d;font-weight:700}
.muted{color:#4d4a45}
.maint{margin:16px auto;max-width:420px;background:#fff3cd;border:1px solid #8a7018;padding:12px 14px}
.a1,.b2{margin:12px auto}
.x7k2,.x9f2,.q-bal,.n-q9,.done-mark{letter-spacing:0}
iframe{border:0;width:100%;height:calc(100vh - 48px);background:#e8e3d8}
.harbor body,.harbor{background:#d9e4ef}
.harbor .bar{background:#1f4e79}
.h-bal{font-weight:700}`;

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}</style></head><body>${body}</body></html>`;
}

function shell(body: string, title = "Member Service Console"): string {
  return page(title, `<div class="bar">COASTAL COMMUNITY CU — MEMBER SERVICE</div>${body}`);
}

function cookie(req: Request, name: string, value?: string): boolean {
  const raw = String(req.headers.cookie || "");
  return value ? raw.includes(`${name}=${value}`) : raw.includes(`${name}=`);
}

function arm(req: Request, res: Response) {
  if (req.query["arm-notice"] === "1") res.cookie("notice", "armed");
  if (req.query["arm-banner"] === "1") res.cookie("banner", "armed");
}

function searchForm(opts: { banner?: boolean; hostile?: boolean }): string {
  const banner = opts.banner
    ? `<div class="maint"><p>Scheduled maintenance window is active. Dismiss to continue the inquiry.</p><button type="button" class="dismiss" onclick="this.parentElement.remove()">Dismiss</button></div>`
    : "";
  if (!opts.hostile) {
    return `${banner}<form method="get" action="/member">
      <table>
        <tr><th colspan="2">Member inquiry</th></tr>
        <tr><td><label for="m">Member number</label></td><td><input id="m" name="id" autocomplete="off" placeholder="10001"></td></tr>
        <tr><td colspan="2"><button type="submit">Find member</button></td></tr>
        <tr><td colspan="2" class="muted">Demo record: 10001</td></tr>
      </table>
    </form>`;
  }
  return `${banner}<form method="get" action="/member">
    <table class="a1"><tr><td>
      <table class="b2">
        <tr><th colspan="2" class="n-q9">Member inquiry</th></tr>
        <tr><td class="n-q9">Member number</td><td><input class="x7k2" name="id" aria-label="Search" autocomplete="off"></td></tr>
        <tr><td colspan="2"><button class="x9f2" type="submit" aria-label="go"><span aria-hidden="true">Find member</span></button></td></tr>
        <tr><td colspan="2" class="muted">Demo record: 10001</td></tr>
      </table>
    </td></tr></table>
  </form>`;
}

function harborForm(): string {
  return `<form class="harbor" method="get" action="/harbor/member">
    <table>
      <tr><th colspan="2">Teller lookup</th></tr>
      <tr><td><label for="acct">Member ID</label></td><td><input id="acct" name="acct" autocomplete="off"></td></tr>
      <tr><td colspan="2"><button class="lookup" type="submit">Lookup</button></td></tr>
    </table>
  </form>`;
}

export function createTarget() {
  const app = express();
  app.use(express.urlencoded({ extended: false }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/", (req: Request, res: Response) => {
    arm(req, res);
    res.send(page("Member Service Console", `<div class="bar">COASTAL COMMUNITY CU — MEMBER SERVICE</div><iframe src="/search" title="inquiry"></iframe>`));
  });

  app.get("/chrome", (_req, res) => {
    res.send(shell(""));
  });

  app.get("/search", (req: Request, res: Response) => {
    arm(req, res);
    res.send(page("Member inquiry", searchForm({ banner: cookie(req, "banner", "armed"), hostile: true })));
  });

  app.get("/harbor", (_req, res) => {
    res.send(page("Harbor teller", `<div class="bar">HARBOR FEDERAL — TELLER WORKSTATION</div>${harborForm()}`));
  });

  app.get("/harbor/member", (req: Request, res: Response) => {
    const id = String(req.query.acct || req.query.id || "");
    if (id !== "10001") {
      return res.status(404).send(page("Member not found", `<div class="bar">HARBOR FEDERAL — TELLER WORKSTATION</div><table>
        <tr><td class="notice" role="alert">Member not found</td></tr>
      </table>`));
    }
    res.send(page("Harbor member", `<div class="bar">HARBOR FEDERAL — TELLER WORKSTATION</div><table>
      <tr><th>Member ID</th><td>${id}</td></tr>
      <tr><th>Name</th><td>Riley Chen</td></tr>
      <tr><th>Product</th><td>Share draft</td></tr>
      <tr><th>Available balance</th><td class="h-bal" aria-label="Available balance">$2,190.04</td></tr>
      <tr><td colspan="2" class="harbor-done"><strong>Harbor profile ready</strong></td></tr>
    </table>`));
  });

  app.get("/member", (req: Request, res: Response) => {
    const id = String(req.query.id || "");
    if (cookie(req, "notice", "armed")) {
      res.cookie("notice_id", id);
      return res.send(shell(`<table>
        <tr><th>System notice</th></tr>
        <tr><td class="notice" role="alert">Overnight posting is in progress. Confirm the member in person before continuing.</td></tr>
        <tr><td>
          <form method="post" action="/notice/ack"><button type="submit">Continue</button></form>
          <p class="muted"><a href="/search">Cancel</a></p>
        </td></tr>
      </table>`, "System notice"));
    }
    if (id === "slow") return setTimeout(() => res.redirect("/member?id=10001"), 2200);
    if (id === "00000") {
      return res.status(503).send(shell(`<table>
        <tr><td class="notice" role="alert">Core posting service unavailable</td></tr>
        <tr><td class="muted">Expected member profile. Observed application fault.</td></tr>
        <tr><td><a href="/search">Return to search</a></td></tr>
      </table>`, "Service fault"));
    }
    if (id !== "10001") {
      return res.status(404).send(shell(`<table>
        <tr><td class="notice" role="alert">Member not found</td></tr>
        <tr><td><a href="/search">Return to search</a></td></tr>
      </table>`, "Member not found"));
    }
    res.send(shell(`<table class="a1"><tr><td><table class="b2">
      <caption>Member profile</caption>
      <tr><th>Member number</th><td>${id}</td></tr>
      <tr><th>Name</th><td>Jordan Lee</td></tr>
      <tr><th>Product</th><td>Savings</td></tr>
      <tr><th>Current balance</th><td class="q-bal">$4,812.37</td></tr>
      <tr><td colspan="2" class="done-mark"><strong>Member record loaded</strong></td></tr>
      <tr><td colspan="2" class="muted">
        <form method="post" action="/member/close"><button type="submit"><span aria-hidden="true">Close membership</span></button></form>
      </td></tr>
    </table></td></tr></table>`, "Member 10001"));
  });

  app.post("/notice/ack", (req: Request, res: Response) => {
    const id = String(req.headers.cookie || "").match(/notice_id=([^;]+)/)?.[1] || "";
    res.cookie("notice", "acked");
    res.redirect(id ? `/member?id=${encodeURIComponent(id)}` : "/search");
  });

  app.post("/member/close", (_req, res) => {
    res.send(shell(`<table>
      <tr><td class="notice" role="alert">Membership closed. This cannot be undone.</td></tr>
      <tr><td class="muted">Demo only — no records are stored. Member 10001 is still available.</td></tr>
      <tr><td><a href="/">Return to search</a></td></tr>
    </table>`, "Closed"));
  });

  return app;
}

if (process.argv[1]?.includes("server.ts")) {
  const port = Number(process.env.PORT || 4317);
  const host = process.env.PORT ? "0.0.0.0" : "127.0.0.1";
  createTarget().listen(port, host, () => {
    console.log(`Target listening on http://${host}:${port}`);
  });
}
