// Headless test harness: launches Chromium with the extension loaded and checks
// the "카카오" tab on a Naver place page. Uses raw CDP (no dependencies).
//
//   node tools/harness.mjs <naverPlaceId|url> [--shot out.png] [--width 400]
//        [--actions sort:LATEST,more,photo,expand,chooser,naverTab] [--chrome path]
//
// Prints a JSON report. Exit code 1 when the tab or panel did not work.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findChrome(explicit) {
  if (explicit) return explicit;
  if (process.env.RAO_CHROME) return process.env.RAO_CHROME;
  const base = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (fs.existsSync(base)) {
    const dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const d of dirs) {
      const exe = path.join(base, d, "chrome-win64", "chrome.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error("Chromium not found: pass --chrome or set RAO_CHROME");
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) {
    this.listeners.push(fn);
  }
  close() {
    this.ws.close();
  }
}

export async function launch({ chrome, headless = true } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "rao-chrome-"));
  const args = [
    `--user-data-dir=${userDir}`,
    "--remote-debugging-port=0",
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--lang=ko-KR",
    "--window-size=1280,1000",
    headless ? "--headless=new" : null,
    "about:blank",
  ].filter(Boolean);
  const proc = spawn(findChrome(chrome), args, { stdio: "ignore" });
  const portFile = path.join(userDir, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  let text = "";
  for (let i = 0; i < 50 && !text.includes("\n"); i++) {
    try {
      text = fs.readFileSync(portFile, "utf8").trim();
    } catch {} // Chrome may still hold the file (EBUSY on Windows)
    if (!text.includes("\n")) await sleep(100);
  }
  const [port, wsPath] = text.split("\n");
  const cdp = await CDP.connect(`ws://127.0.0.1:${port}${wsPath}`);
  return {
    cdp,
    async close() {
      try {
        await cdp.send("Browser.close");
      } catch {}
      cdp.close();
      proc.kill();
      await sleep(300);
      try {
        fs.rmSync(userDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openPage(browser, url, { width = 400, height = 1200 } = {}) {
  const { cdp } = browser;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const logs = [];
  cdp.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") logs.push("exception: " + m.params.exceptionDetails.text + " " + (m.params.exceptionDetails.exception?.description || ""));
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      logs.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
  });
  const s = (method, params) => cdp.send(method, params, sessionId);
  await s("Page.enable");
  await s("Runtime.enable");
  await s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await s("Page.navigate", { url });
  const page = {
    send: s,
    logs,
    async eval(fn, arg) {
      const expr = `(${fn})(${JSON.stringify(arg ?? null)})`;
      const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(fn, arg, timeout = 15000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          const v = await page.eval(fn, arg);
          if (v) return v;
        } catch {}
        await sleep(200);
      }
      return null;
    },
    async click(selector) {
      const box = await page.eval((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, selector);
      if (!box) throw new Error("not found: " + selector);
      for (const type of ["mousePressed", "mouseReleased"])
        await s("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    },
    async screenshot(file, full = true) {
      let clip;
      if (full) {
        const { contentSize } = await s("Page.getLayoutMetrics");
        clip = { x: 0, y: 0, width: width, height: Math.min(contentSize.height, 6000), scale: 1 };
      }
      const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: full, clip });
      fs.writeFileSync(file, Buffer.from(data, "base64"));
      return file;
    },
  };
  return page;
}

/** State of the extension UI on the page. */
function readState() {
  const tab = document.querySelector(".rao-tab");
  const panel = document.querySelector("#rao-panel");
  const q = (s) => panel?.querySelector(s);
  const txt = (s) => q(s)?.textContent.trim() || null;
  const items = panel ? [...panel.querySelectorAll(".rao-item")] : [];
  const hidden = document.querySelectorAll("[data-rao-hidden]").length;
  const tabs = [...document.querySelectorAll('[role="tablist"] a[role="tab"]')].map((t) => t.textContent.trim());
  return {
    url: location.href,
    tabs,
    tabPresent: !!tab,
    tabActive: tab?.getAttribute("aria-selected") === "true",
    panelPresent: !!panel,
    hiddenSiblings: hidden,
    view: q(".rao-chooser") ? "chooser" : q(".rao-skeleton") ? "loading" : q(".rao-summary") ? "reviews" : q(".rao-empty") ? "error-or-empty" : panel ? "unknown" : "none",
    error: txt(".rao-empty-desc"),
    matchedName: txt(".rao-matched-name"),
    matchedAddr: txt(".rao-matched-addr"),
    matchedLabel: txt(".rao-matched-label"),
    score: txt(".rao-score"),
    count: txt(".rao-score-count"),
    strengths: [...(panel?.querySelectorAll(".rao-bar") || [])].map((b) => b.textContent.trim()),
    sort: txt(".rao-sort-btn.is-on"),
    photoOnly: !!q(".rao-check input")?.checked,
    items: items.length,
    itemsWithPhotos: items.filter((i) => i.querySelector(".rao-photo")).length,
    firstItem: items[0]
      ? {
          nick: items[0].querySelector(".rao-nick-name")?.textContent,
          rating: items[0].querySelector(".rao-rating")?.textContent,
          date: items[0].querySelector(".rao-date")?.textContent,
          text: items[0].querySelector(".rao-text")?.textContent.slice(0, 80),
        }
      : null,
    moreButton: !!q(".rao-more"),
    emptyTitle: txt(".rao-empty-title"),
    candidates: [...(panel?.querySelectorAll(".rao-cand-name") || [])].map((c) => c.textContent).slice(0, 6),
    brokenImages: [...(panel?.querySelectorAll("img") || [])].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute("src")).length,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  };
}

async function settle(page) {
  return page.waitFor(() => {
    const p = document.querySelector("#rao-panel");
    if (!p) return false;
    if (p.querySelector(".rao-skeleton, .rao-loading, .rao-more .rao-spinner")) return false;
    return true;
  }, null, 25000);
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = { width: 400, actions: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--shot") opt.shot = argv[++i];
    else if (a === "--width") opt.width = Number(argv[++i]);
    else if (a === "--actions") opt.actions = argv[++i].split(",").filter(Boolean);
    else if (a === "--chrome") opt.chrome = argv[++i];
    else if (a === "--headed") opt.headed = true;
    else if (a === "--height") opt.height = Number(argv[++i]);
    else if (a === "--viewport") opt.viewportOnly = true;
    else rest.push(a);
  }
  const target = rest[0];
  if (!target) {
    console.error("usage: node tools/harness.mjs <naverPlaceId|url> [--shot out.png] [--actions ...]");
    process.exit(2);
  }
  const url = /^https?:/.test(target) ? target : `https://pcmap.place.naver.com/place/${target}/home`;
  const browser = await launch({ chrome: opt.chrome, headless: !opt.headed });
  const report = { url, steps: [] };
  let failed = false;
  try {
    const page = await openPage(browser, url, { width: opt.width, height: opt.height || 1200 });
    const tabOk = await page.waitFor(() => !!document.querySelector(".rao-tab"), null, 20000);
    report.initial = await page.eval(readState);
    if (!tabOk) {
      failed = true;
      report.problem = "tab not injected";
    } else {
      await page.eval(() => document.querySelector(".rao-tab").click());
      await settle(page);
      report.afterOpen = await page.eval(readState);
      for (const act of opt.actions) {
        const [name, arg] = act.split(":");
        try {
          if (name === "sort") {
            const label = arg === "LATEST" ? "최신순" : "추천순";
            await page.eval((l) => [...document.querySelectorAll(".rao-sort-btn")].find((b) => b.textContent === l)?.click(), label);
          } else if (name === "more") await page.click(".rao-more");
          else if (name === "photo") await page.click(".rao-check");
          else if (name === "expand") await page.click(".rao-toggle");
          else if (name === "chooser") await page.click(".rao-matched .rao-link-btn");
          else if (name === "search") {
            await page.eval((q) => {
              const i = document.querySelector(".rao-search-input");
              i.value = q;
              i.closest("form").requestSubmit();
            }, arg);
          } else if (name === "pick") await page.click(`.rao-cand-name`);
          else if (name === "viewer") {
            await page.click(".rao-photo");
            await sleep(500);
            report.steps.push({ action: act, viewerOpen: await page.eval(() => !!document.querySelector(".rao-viewer")) });
            await page.eval(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
            continue;
          } else if (name === "naverTab") {
            await page.eval(() => document.querySelector('[role="tablist"] a[role="tab"]:not(.rao-tab)')?.click());
            await sleep(1500);
            report.steps.push({ action: act, state: await page.eval(readState) });
            continue;
          } else if (name === "back") {
            await page.eval(() => document.querySelector(".rao-tab").click());
          }
          await sleep(300);
          await settle(page);
          report.steps.push({ action: act, state: await page.eval(readState) });
        } catch (e) {
          report.steps.push({ action: act, error: e.message });
        }
      }
      if (opt.shot) {
        if (opt.viewportOnly) await page.eval(() => document.querySelector("#rao-panel")?.scrollIntoView());
        report.screenshot = await page.screenshot(path.resolve(opt.shot), !opt.viewportOnly);
      }
      const s = report.afterOpen;
      if (!s.panelPresent || s.view === "none" || s.view === "unknown") {
        failed = true;
        report.problem = "panel not rendered";
      }
    }
    report.consoleErrors = page.logs;
  } catch (e) {
    failed = true;
    report.problem = e.message;
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify(report, null, 2));
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
