import express from "express";

export function createTarget() {
  const app = express(); app.use(express.urlencoded({ extended: false }));
  app.get("/", (_req, res) => res.send(`<!doctype html><html><head><title>Member Service Console</title><style>body{font:16px Georgia;background:#e8e3d8;margin:0}.bar{background:#18324a;color:white;padding:14px}table{margin:40px auto;background:white;border:1px solid #888;padding:24px}td{padding:9px}button{padding:7px 18px}.notice{color:#8b1d1d}</style></head><body><div class=bar>COASTAL COMMUNITY CU — MEMBER SERVICE</div><form method=get action=/member><table><tr><th colspan=2>Member inquiry</th></tr><tr><td><label for=m>Member number</label></td><td><input id=m name=id autocomplete=off></td></tr><tr><td colspan=2><button type=submit>Find member</button></td></tr></table></form></body></html>`));
  app.get("/member", (req, res) => {
    const id = String(req.query.id || "");
    if (id === "slow") return setTimeout(() => res.redirect("/member?id=10001"), 2200);
    if (id !== "10001") return res.status(404).send(`<html><body><div class=bar>MEMBER SERVICE</div><table><tr><td class=notice role=alert>Member not found</td></tr><tr><td><a href=/>Return to search</a></td></tr></table></body></html>`);
    res.send(`<html><head><title>Member 10001</title><style>body{font:16px Georgia;background:#e8e3d8}.bar{background:#18324a;color:#fff;padding:14px}table{margin:30px auto;background:white;border-collapse:collapse}td,th{border:1px solid #777;padding:12px}</style></head><body><div class=bar>MEMBER SERVICE</div><table><caption>Member profile</caption><tr><th>Name</th><td>Jordan Lee</td></tr><tr><th>Product</th><td>Savings</td></tr><tr><th>Current balance</th><td class=balance aria-label="Current savings balance">$4,812.37</td></tr><tr><td colspan=2><strong>Member record loaded</strong></td></tr></table></body></html>`);
  });
  return app;
}

if (process.argv[1]?.endsWith("server.ts")) createTarget().listen(4317, "127.0.0.1", () => console.log("Target listening on http://127.0.0.1:4317"));
