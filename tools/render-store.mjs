// Renders the Chrome Web Store images from store/design/shots.html with a
// headless Chromium via tools/harness.mjs (RAO_CHROME, or Playwright's Chromium).
//   store/screenshot-1..3.png  1280 x 800
//   store/promo-small.png       440 x 280
//   store/promo-marquee.png    1400 x 560
// Needs the raw captures in store/raw/ (git-ignored; see store/listing.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, openPage } from "./harness.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORE = path.join(ROOT, "store");

const url = pathToFileURL(path.join(STORE, "design", "shots.html")).href;
const jobs = [
  ["screenshot-1.png", "n=1", 1280, 800],
  ["screenshot-2.png", "n=2", 1280, 800],
  ["screenshot-3.png", "n=3", 1280, 800],
  ["promo-small.png", "promo=small", 440, 280],
  ["promo-marquee.png", "promo=marquee", 1400, 560],
];
const browser = await launch();
try {
  for (const [file, query, w, h] of jobs) {
    const page = await openPage(browser, `${url}?${query}`, { width: w, height: h });
    await page.waitFor(() => document.readyState === "complete" && [...document.images].every((i) => i.complete));
    await new Promise((r) => setTimeout(r, 300));
    const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
    fs.writeFileSync(path.join(STORE, file), Buffer.from(data, "base64"));
    console.log(file);
  }
} finally {
  await browser.close();
}
