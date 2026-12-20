// Renders icons/icon{16,48,128}.png from icons/icon.svg (48, 128) and
// icons/icon-small.svg (16) with headless Chromium via tools/harness.mjs.
// The 48px icon crops the 16px store padding off icon.svg.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, openPage } from "./harness.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ICONS = path.join(ROOT, process.argv[2] || "icons");
const read = (f) => fs.readFileSync(path.join(ROOT, "icons", f), "utf8");

const jobs = [
  [16, read("icon-small.svg")],
  [48, read("icon.svg").replace('viewBox="0 0 128 128"', 'viewBox="16 16 96 96"')],
  [128, read("icon.svg")],
];
fs.mkdirSync(ICONS, { recursive: true });
const browser = await launch();
try {
  for (const [size, svg] of jobs) {
    const html = `<!DOCTYPE html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`;
    const page = await openPage(browser, "data:text/html;base64," + Buffer.from(html).toString("base64"), { width: size, height: size });
    await page.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page.waitFor(() => document.readyState === "complete");
    const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
    fs.writeFileSync(path.join(ICONS, `icon${size}.png`), Buffer.from(data, "base64"));
    console.log(`icon${size}.png`);
  }
} finally {
  await browser.close();
}
