#!/usr/bin/env node
// Makes the home-screen icons (PNG) from docs/icon.svg, using Microsoft Edge or Chrome to draw them.
//   node tools/make_icons.mjs
// To change the app's picture: replace docs/icon.svg (a full square, drawing inside the middle 80%) and run this again.
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";

const DOCS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs");
const browser = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((f) => fs.existsSync(f));
if (!browser) { console.error("Microsoft Edge or Chrome is needed to draw the icons."); process.exit(1); }

const out = [["icon-512.png", 512], ["icon-192.png", 192], ["apple-touch-icon.png", 180], ["icon-maskable-512.png", 512]];
const src = "data:image/svg+xml;base64," + fs.readFileSync(path.join(DOCS, "icon.svg")).toString("base64");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sm-icons-"));
const page = path.join(tmp, "draw.html");
fs.writeFileSync(page, `<!doctype html><body><script>
const i = new Image();
i.onload = () => { document.body.textContent = "PNGS:" + JSON.stringify(${JSON.stringify(out.map((o) => o[1]))}.map((n) => {
  const c = document.createElement("canvas"); c.width = c.height = n; c.getContext("2d").drawImage(i, 0, 0, n, n); return c.toDataURL("image/png").split(",")[1]; })) + ":END"; };
i.src = "${src}";
</script>`);
const r = spawnSync(browser, ["--headless=new", "--disable-gpu", "--user-data-dir=" + path.join(tmp, "profile"), "--virtual-time-budget=4000", "--dump-dom", pathToFileURL(page).href],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
const m = /PNGS:(\[.*?\]):END/s.exec(r.stdout || "");
if (!m) { console.error("The browser didn't draw the icons.", r.stderr || ""); process.exit(1); }
JSON.parse(m[1]).forEach((b64, n) => { fs.writeFileSync(path.join(DOCS, out[n][0]), Buffer.from(b64, "base64")); console.log("wrote docs/" + out[n][0]); });
