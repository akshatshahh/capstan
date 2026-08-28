import express, { type Request, type Response } from "express";

const css = `body{font:16px Georgia,serif;background:#e8e3d8;margin:0}
.bar{background:#18324a;color:#fff;padding:12px 16px;letter-spacing:.03em}
table{margin:32px auto;background:#fff;border:1px solid #6d6a62;border-collapse:collapse}
td,th{padding:10px 14px;border:1px solid #8a867c;text-align:left}
button{padding:7px 18px}
.notice{color:#8b1d1d;font-weight:700}
.muted{color:#4d4a45}`;

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}</style></head><body>${body}</body></html>`;
}

function shell(body: string, title = "Member Service Console"): string {
  return page(title, `<div class="bar">COASTAL COMMUNITY CU — MEMBER SERVICE</div>${body}`);
}

function searchForm(): string {
  return `<form method="get" action="/member">
      <table>
        <tr><th colspan="2">Member inquiry</th></tr>
        <tr><td><label for="m">Member number</label></td><td><input id="m" name="id" autocomplete="off" placeholder="10001"></td></tr>
        <tr><td colspan="2"><button type="submit">Find member</button></td></tr>
        <tr><td colspan="2" class="muted">Demo record: 10001</td></tr>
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
    if (req.query["arm-notice"] === "1") res.cookie("notice", "armed");
    res.send(shell(searchForm()));
  });

  app.get("/chrome", (_req, res) => {
    res.send(shell(""));
  });

  app.get("/search", (_req, res) => {
    res.send(shell(searchForm(), "Member inquiry"));
  });

  app.get("/member", (req: Request, res: Response) => {
    const id = String(req.query.id || "");
    const notice = String(req.headers.cookie || "").includes("notice=armed");
    if (notice) {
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
    if (id !== "10001") {
      return res.status(404).send(shell(`<table>
        <tr><td class="notice" role="alert">Member not found</td></tr>
        <tr><td><a href="/search">Return to search</a></td></tr>
      </table>`, "Member not found"));
    }
    res.send(shell(`<table>
      <caption>Member profile</caption>
      <tr><th>Member number</th><td>${id}</td></tr>
      <tr><th>Name</th><td>Jordan Lee</td></tr>
      <tr><th>Product</th><td>Savings</td></tr>
      <tr><th>Current balance</th><td class="balance" aria-label="Current savings balance">$4,812.37</td></tr>
      <tr><td colspan="2"><strong>Member record loaded</strong></td></tr>
      <tr><td colspan="2" class="muted">
        <form method="post" action="/member/close"><button type="submit">Close membership</button></form>
      </td></tr>
    </table>`, "Member 10001"));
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
