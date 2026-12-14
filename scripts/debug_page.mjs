// Launch headless chromium, capture console/errors, screenshot a URL.
// usage: node debug_page.mjs http://127.0.0.1:8123/index.html out.png [waitMs]
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const url = process.argv[2];
const out = process.argv[3] || "/tmp/opencode/page.png";
const waitMs = Number(process.argv[4] || 6000);
const port = 9333;

const chrome = spawn("chromium", [
  "--headless=new", "--no-sandbox", "--disable-gpu-sandbox",
  "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  "--window-size=1400,900", `--remote-debugging-port=${port}`,
  "--user-data-dir=/tmp/opencode/chrome-prof", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error("no devtools target");
}

const wsUrl = await getTarget();
const ws = new WebSocket(wsUrl);
let id = 0;
const pending = new Map();
const logs = [];
const send = (method, params = {}) => new Promise((resolve) => {
  const mid = ++id;
  pending.set(mid, resolve);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
  if (msg.method === "Runtime.consoleAPICalled") {
    logs.push(`[console.${msg.params.type}] ` + msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
  }
  if (msg.method === "Runtime.exceptionThrown") {
    const e = msg.params.exceptionDetails;
    logs.push(`[EXCEPTION] ${e.text} ${e.exception?.description ?? ""}`);
  }
  if (msg.method === "Log.entryAdded") {
    logs.push(`[log.${msg.params.entry.level}] ${msg.params.entry.text}`);
  }
};
await new Promise((r) => (ws.onopen = r));
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(waitMs);
const expr = process.argv[5];
if (expr) {
  const res = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  console.log(JSON.stringify(res.result?.value ?? res, null, 1));
  ws.close(); chrome.kill("SIGKILL"); process.exit(0);
}
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(out, Buffer.from(shot.data, "base64"));
console.log(logs.length ? logs.join("\n") : "(no console output)");
console.log(`screenshot -> ${out}`);
ws.close();
chrome.kill("SIGKILL");
process.exit(0);
