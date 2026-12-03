// live-browser: a real Chromium drawn inside a Herdr terminal.
//
// Headless Chrome renders the page; its CDP screencast frames are drawn into this
// terminal with the Kitty graphics protocol, and mouse, wheel and keys typed here
// are sent back to the page. The browser stays open to other CDP clients
// (Playwright's connectOverCDP, Browser Use), so an agent can drive it while you
// watch, and you can click in between without disconnecting it.
//
// Run with: node --experimental-websocket browser.js [url] [--mode=fit|web|mobile|both]
//   [--port=9333] [--scale=1.5] [--slot]   (--slot: shown in a layout's browser column)
// Open a URL from outside: write "url\nstamp\nmode" to <state>/open.txt (launch.js does this).
// While it runs, <state>/cdp.json says where it is: pid, port, url, mode, page target.

"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const ESC = "\x1b";
const ST = ESC + String.fromCharCode(92);
const STATE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache"), "herdr-live-browser");
const OPEN_FILE = path.join(STATE, "open.txt");
const INFO_FILE = path.join(STATE, "cdp.json");
// Options come as arguments (hc run starts programs with the core's environment):
//   browser.js [url] [--mode=fit|web|mobile|both] [--port=9333] [--scale=1.5]
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, ...v] = a.slice(2).split("="); return [k, v.length ? v.join("=") : "1"]; }));
const URL_ARG = process.argv.slice(2).find((a) => !a.startsWith("--"));
const PORT = Number(ARGS.port || process.env.LIVE_BROWSER_PORT || 9333);
const WEB_WIDTH = 1280; // CSS px of the desktop view
const PHONE = { width: 390, height: 844 }; // CSS px of the mobile view
fs.mkdirSync(STATE, { recursive: true });

// ---------- look ----------
// No colors of its own by default: the bar and frames use the terminal's
// foreground, dim, bold, reverse and its ANSI red/yellow/green, so they follow
// whatever Herdr theme is on. Each part is an SGR code ("2", "1;4", "38;5;244",
// "38;2;82;112;143"), set in <state>/config.json under "theme"; "" means plain.
// `live-browser config` shows and sets them. Changes apply within a second.
const CONFIG_FILE = path.join(STATE, "config.json");
const { THEME_DEFAULTS } = require("./look.js");
let theme = { ...THEME_DEFAULTS };
let look = { frames: true, colorScheme: "page" }; // colorScheme: page | light | dark
let configStamp = "";
function loadConfig() {
  let stamp = "";
  try { stamp = String(fs.statSync(CONFIG_FILE).mtimeMs); } catch {}
  if (stamp === configStamp) return false;
  configStamp = stamp;
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch {}
  theme = { ...THEME_DEFAULTS, ...(c.theme || {}) };
  look = { frames: c.frames !== false, colorScheme: ["light", "dark"].includes(c.colorScheme) ? c.colorScheme : "page" };
  return true;
}
loadConfig();
const sgr = (code) => (code ? `\x1b[${code}m` : "");

// ---------- Chrome ----------

function findChrome() {
  const env = process.env.LIVE_BROWSER_CHROME;
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const local = process.env.LOCALAPPDATA || "";
  const list = [
    env,
    path.join(pf, "Google/Chrome/Application/chrome.exe"),
    path.join(pf86, "Google/Chrome/Application/chrome.exe"),
    path.join(local, "Google/Chrome/Application/chrome.exe"),
    path.join(pf86, "Microsoft/Edge/Application/msedge.exe"),
    path.join(pf, "Microsoft/Edge/Application/msedge.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return list.find((p) => p && fs.existsSync(p));
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

async function startChrome() {
  const exe = findChrome();
  if (!exe) throw new Error("Chrome or Edge not found. Set LIVE_BROWSER_CHROME to its path.");
  // A browser killed hard (hc kill on Windows) leaves its Chrome behind on our port: close it,
  // or the new Chrome would hand off to it and exit.
  try {
    const old = await getJson(`http://127.0.0.1:${PORT}/json/version`);
    const ws = new WebSocket(old.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try { await getJson(`http://127.0.0.1:${PORT}/json/version`); } catch { break; }
    }
    await new Promise((r) => setTimeout(r, 300));
  } catch { /* nothing there */ }
  const chrome = spawn(exe, [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(STATE, "profile")}`,
    "--no-first-run", "--no-default-browser-check", "--mute-audio",
    "--disable-features=Translate", "--hide-crash-restore-bubble",
    "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  for (let i = 0; i < 100; i++) {
    try { return { chrome, version: await getJson(`http://127.0.0.1:${PORT}/json/version`) }; }
    catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`Chrome did not open its debugging port ${PORT} (another browser on it?)`);
}

// ---------- CDP (one socket, flat sessions) ----------

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.next = 1;
    this.pending = new Map();
    this.handlers = [];
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) for (const h of this.handlers) h(msg);
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params = {}, sessionId) {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.handlers.push(fn); }
}

// ---------- terminal ----------

const out = (s) => process.stdout.write(s);
const term = { cols: process.stdout.columns || 80, rows: process.stdout.rows || 24, pxW: 0, pxH: 0 };
const cellW = () => (term.pxW ? term.pxW / term.cols : 9);
const cellH = () => (term.pxH ? term.pxH / term.rows : 18);

function kitty(b64, id, cols, rows) {
  let s = "";
  for (let i = 0; i < b64.length; i += 4096) {
    const more = i + 4096 < b64.length ? 1 : 0;
    const chunk = b64.slice(i, i + 4096);
    s += i === 0
      ? `${ESC}_Ga=T,f=100,t=d,i=${id},p=1,q=2,C=1,c=${cols},r=${rows},m=${more};${chunk}${ST}`
      : `${ESC}_Gm=${more},q=2;${chunk}${ST}`;
  }
  return s;
}

// ---------- state ----------

const views = []; // { kind: "web"|"mobile", session, target, css: {w,h}, dsf, rect: {col,row,cols,rows}, ids: [a,b], flip, frame }
let cdp;
// fit: the page at its natural size in this column; web: a 1280px desktop scaled down;
// mobile: a phone; both: desktop and phone side by side.
let mode = ["fit", "web", "mobile", "both"].find((m) => m === (ARGS.mode || process.env.LIVE_BROWSER_MODE)) || "fit";
// Screen pixels per CSS pixel for "fit". The cell height stands in for the window's zoom.
const fitScale = () => Number(ARGS.scale || process.env.LIVE_BROWSER_SCALE) || Math.max(1, Math.min(3, cellH() / 25));
let url = URL_ARG || "";
let editing = null; // URL text being typed in the bar
let draft = ""; // what was typed there when you clicked away, until it's used
let caret = 0; // where in editing (in characters) the next one goes
let selAll = false; // the whole address is selected: typing replaces it
let editView = null; // how the field is drawn, to turn a click into a caret position
let status = "";
let bar = []; // clickable bar regions: { from, to, action }

const termColors = { fg: null, bg: null };

function area() {
  // Row 1: the bar. Last row: status. Between: the page.
  return { col: 1, row: 2, cols: term.cols, rows: Math.max(3, term.rows - 2) };
}

// Web, Mobile and Both draw device chrome around the page: a window caption over
// the desktop view and a phone outline around the phone view.
let frames = [];

function layoutViews() {
  const a = area();
  frames = [];
  if (mode === "fit" || !look.frames) {
    if (mode !== "fit") return plainViews(a);
    const boxW = a.cols * cellW(), boxH = a.rows * cellH();
    const dsf = fitScale();
    const css = { width: Math.floor(boxW / dsf), height: Math.floor(boxH / dsf) };
    return [{ kind: "fit", slot: "main", css, dsf, rect: { col: a.col, row: a.row, cols: a.cols, rows: a.rows } }];
  }
  // A pane taller than it is wide (a column): the desktop over the phone.
  if (mode === "both" && a.rows * cellH() > a.cols * cellW() * 1.15) return stackedViews(a);
  const kinds = mode === "both" ? ["web", "mobile"] : [mode];
  // The phone takes the width its height allows (plus its outline), at most 42%.
  const phoneCols = () => {
    const innerH = (a.rows - 2) * cellH();
    const w = Math.ceil((innerH * PHONE.width) / PHONE.height / cellW()) + 4;
    return Math.max(12, Math.min(Math.round(a.cols * 0.42), w));
  };
  const pc = mode === "both" ? phoneCols() : a.cols;
  let col = a.col;
  return kinds.map((kind) => {
    const cols = mode === "both" ? (kind === "mobile" ? pc : a.cols - pc - 2) : a.cols;
    let spec;
    if (kind === "mobile") {
      // Outline: label in the top border, 1 cell of side and bottom border.
      const innerCols = cols - 4, innerRows = a.rows - 2;
      const dsf = Math.min((innerCols * cellW()) / PHONE.width, (innerRows * cellH()) / PHONE.height);
      const imgCols = Math.max(1, Math.round((PHONE.width * dsf) / cellW()));
      const imgRows = Math.max(1, Math.min(innerRows, Math.round((PHONE.height * dsf) / cellH())));
      const left = col + Math.floor((cols - imgCols - 2) / 2);
      const rect = { col: left + 1, row: a.row + 1, cols: imgCols, rows: imgRows };
      frames.push({ kind: "phone", col: left, row: a.row, cols: imgCols + 2, rows: imgRows + 2, label: ` iPhone · ${PHONE.width}×${PHONE.height} ` });
      spec = { kind, slot: "phone", css: { ...PHONE }, dsf, rect };
    } else if (mode === "both") {
      const innerCols = cols - 2, innerRows = a.rows - 2;
      const dsf = Math.min(1.5, (innerCols * cellW()) / WEB_WIDTH);
      // As tall as the phone beside it (at least 16:10), so the two stand level.
      const pdsf = Math.min(((pc - 4) * cellW()) / PHONE.width, (innerRows * cellH()) / PHONE.height);
      const phonePx = Math.round((PHONE.height * pdsf) / cellH()) * cellH();
      const height = Math.max(Math.round(WEB_WIDTH * 0.625), Math.floor(Math.min(innerRows * cellH(), phonePx) / dsf));
      const css = { width: WEB_WIDTH, height };
      const imgCols = Math.max(1, Math.min(innerCols, Math.round((css.width * dsf) / cellW())));
      const imgRows = Math.max(1, Math.min(innerRows, Math.round((css.height * dsf) / cellH())));
      const left = col + Math.floor((cols - imgCols - 2) / 2);
      frames.push({ kind: "window", col: left, row: a.row, cols: imgCols + 2, rows: imgRows + 2, label: `Desktop · ${WEB_WIDTH}px` });
      spec = { kind, slot: "main", css, dsf, rect: { col: left + 1, row: a.row + 1, cols: imgCols, rows: imgRows } };
    } else {
      const boxW = cols * cellW(), boxH = (a.rows - 1) * cellH();
      const dsf = Math.min(1.5, boxW / WEB_WIDTH);
      const css = { width: WEB_WIDTH, height: Math.max(200, Math.floor(boxH / dsf)) };
      const imgCols = Math.max(1, Math.min(cols, Math.round((css.width * dsf) / cellW())));
      const rect = { col: col + Math.floor((cols - imgCols) / 2), row: a.row + 1, cols: imgCols, rows: a.rows - 1 };
      frames.push({ kind: "caption", col: rect.col, row: a.row, cols: imgCols, label: `Desktop · ${WEB_WIDTH}px` });
      spec = { kind, slot: "main", css, dsf, rect };
    }
    col += cols + 2;
    return spec;
  }).map((spec, i) => {
    // Center each device in the pane's height (frames[i] belongs to spec i).
    if (mode === "web") return spec;
    const f = frames[i];
    const shift = Math.max(0, Math.floor((a.rows - f.rows) / 2));
    f.row += shift;
    spec.rect.row += shift;
    return spec;
  });
}

// Both in a tall pane: a 16:10 desktop window across the top, the phone under it,
// the pair centered; rows the phone can't use (it's as wide as the pane) go to the window.
function stackedViews(a) {
  const ch = cellH(), cw = cellW();
  const dsf = Math.min(1.5, ((a.cols - 2) * cw) / WEB_WIDTH);
  let webRows = Math.round((WEB_WIDTH * 0.625 * dsf) / ch);
  const phoneMaxRows = Math.floor(((a.cols - 4) * cw * PHONE.height) / PHONE.width / ch);
  // Window frame + gap + phone frame fill the pane; the phone gets at least 40%.
  webRows = Math.max(3, Math.min(webRows, Math.floor((a.rows - 5) * 0.6)));
  let phoneRows = Math.min(phoneMaxRows, a.rows - webRows - 5);
  if (phoneRows === phoneMaxRows) webRows = Math.max(webRows, a.rows - phoneRows - 5);
  const pdsf = Math.min(((a.cols - 4) * cw) / PHONE.width, (phoneRows * ch) / PHONE.height);
  const pCols = Math.max(1, Math.round((PHONE.width * pdsf) / cw));
  const pRows = Math.max(1, Math.min(phoneRows, Math.round((PHONE.height * pdsf) / ch)));
  const wCols = Math.max(1, Math.min(a.cols - 2, Math.round((WEB_WIDTH * dsf) / cw)));
  const used = webRows + 2 + 1 + pRows + 2;
  const top = a.row + Math.max(0, Math.floor((a.rows - used) / 2));
  const wLeft = a.col + Math.floor((a.cols - wCols - 2) / 2);
  const pLeft = a.col + Math.floor((a.cols - pCols - 2) / 2);
  const pTop = top + webRows + 3;
  frames.push({ kind: "window", col: wLeft, row: top, cols: wCols + 2, rows: webRows + 2, label: `Desktop · ${WEB_WIDTH}px` });
  frames.push({ kind: "phone", col: pLeft, row: pTop, cols: pCols + 2, rows: pRows + 2, label: ` iPhone · ${PHONE.width}×${PHONE.height} ` });
  return [
    { kind: "web", slot: "main", css: { width: WEB_WIDTH, height: Math.floor((webRows * ch) / dsf) }, dsf, rect: { col: wLeft + 1, row: top + 1, cols: wCols, rows: webRows } },
    { kind: "mobile", slot: "phone", css: { ...PHONE }, dsf: pdsf, rect: { col: pLeft + 1, row: pTop + 1, cols: pCols, rows: pRows } },
  ];
}

// Web, Mobile and Both without device frames: the views side by side, top-aligned.
function plainViews(a) {
  const kinds = mode === "both" ? ["web", "mobile"] : [mode];
  const pxH = a.rows * cellH();
  const pc = mode === "both" ? Math.max(8, Math.min(Math.round(a.cols * 0.42), Math.ceil((pxH * PHONE.width) / PHONE.height / cellW()))) : a.cols;
  let col = a.col;
  return kinds.map((kind) => {
    const cols = mode === "both" ? (kind === "mobile" ? pc : a.cols - pc - 1) : a.cols;
    const boxW = cols * cellW();
    let css, dsf;
    if (kind === "mobile") { css = { ...PHONE }; dsf = Math.min(boxW / PHONE.width, pxH / PHONE.height); }
    else { dsf = Math.min(1.5, boxW / WEB_WIDTH); css = { width: WEB_WIDTH, height: Math.max(200, Math.floor(pxH / dsf)) }; }
    const imgCols = Math.max(1, Math.min(cols, Math.round((css.width * dsf) / cellW())));
    const imgRows = Math.max(1, Math.min(a.rows, Math.round((css.height * dsf) / cellH())));
    const spec = { kind, slot: kind === "mobile" ? "phone" : "main", css, dsf, rect: { col: col + Math.floor((cols - imgCols) / 2), row: a.row, cols: imgCols, rows: imgRows } };
    col += cols + 1;
    return spec;
  });
}

function drawFrames() {
  if (!look.frames) return;
  const line = sgr(theme.frame), text = sgr(theme.label), rst = "\x1b[0m";
  const dots = (gap) => theme.dots.map((c) => sgr(c) + "●" + rst).join(gap);
  let s = `${ESC}7`;
  for (const f of frames) {
    if (f.kind === "caption") {
      const label = f.label.slice(0, Math.max(0, f.cols - 8));
      s += `${ESC}[${f.row};${f.col}H ${dots(" ")}  ${text}${label}${rst}`;
    } else if (f.kind === "window") {
      const w = f.cols - 2;
      const label = w >= f.label.length + 10 ? ` ${f.label} ` : "";
      const rest = Math.max(0, w - 6 - label.length);
      s += `${ESC}[${f.row};${f.col}H${line}╭─ ${rst}${dots("")}${line} ${rst}${text}${label}${rst}${line}${"─".repeat(rest)}╮`;
      for (let r = 1; r < f.rows - 1; r++) s += `${ESC}[${f.row + r};${f.col}H│${ESC}[${f.row + r};${f.col + f.cols - 1}H│`;
      s += `${ESC}[${f.row + f.rows - 1};${f.col}H╰${"─".repeat(w)}╯${rst}`;
    } else {
      const w = f.cols - 2;
      const label = f.label.length + 4 <= w ? f.label : "";
      const left = Math.floor((w - label.length) / 2);
      s += `${ESC}[${f.row};${f.col}H${line}╭${"─".repeat(left)}${rst}${text}${label}${rst}${line}${"─".repeat(w - left - label.length)}╮`;
      for (let r = 1; r < f.rows - 1; r++) s += `${ESC}[${f.row + r};${f.col}H│${ESC}[${f.row + r};${f.col + f.cols - 1}H│`;
      const notch = Math.max(0, Math.min(6, w - 2));
      const side = Math.floor((w - notch) / 2);
      s += `${ESC}[${f.row + f.rows - 1};${f.col}H╰${"─".repeat(side)}${rst}${sgr(theme.homeBar)}${"━".repeat(notch)}${rst}${line}${"─".repeat(w - side - notch)}╯${rst}`;
    }
  }
  out(s + `${ESC}8`);
}


async function ensureViews() {
  const specs = layoutViews();
  // Drop views no longer shown.
  for (const v of views.filter((v) => !specs.some((s) => s.slot === v.slot))) {
    await cdp.send("Page.stopScreencast", {}, v.session).catch(() => {});
    out(`${ESC}_Ga=d,d=I,i=${v.ids[0]},q=2${ST}${ESC}_Ga=d,d=I,i=${v.ids[1]},q=2${ST}`);
    await cdp.send("Target.closeTarget", { targetId: v.target }).catch(() => {});
    views.splice(views.indexOf(v), 1);
  }
  for (const s of specs) {
    let v = views.find((x) => x.slot === s.slot);
    if (!v) {
      const target = s.slot === "main" && firstTarget ? firstTarget : (await cdp.send("Target.createTarget", { url, newWindow: true })).targetId;
      if (s.slot === "main") firstTarget = null;
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target, flatten: true });
      v = { slot: s.slot, target, session: sessionId, ids: s.slot === "main" ? [11, 12] : [21, 22], flip: 0 };
      views.push(v);
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId).catch(() => {});
      if (s.kind === "mobile") await cdp.send("Emulation.setUserAgentOverride", {
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      }, sessionId);
      if (s.kind === "mobile") await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
    }
    Object.assign(v, { kind: s.kind, css: s.css, dsf: s.dsf, rect: s.rect });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: look.colorScheme === "page" ? "" : look.colorScheme }],
    }, v.session).catch(() => {});
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: s.css.width, height: s.css.height, deviceScaleFactor: s.dsf, mobile: s.kind === "mobile",
    }, v.session);
    await cdp.send("Page.stopScreencast", {}, v.session).catch(() => {});
    await cdp.send("Page.startScreencast", {
      format: "png", everyNthFrame: 1,
      maxWidth: Math.round(s.css.width * s.dsf), maxHeight: Math.round(s.css.height * s.dsf),
    }, v.session);
  }
  // Only a new view loads the page: a relayout (focus, resize, config) never reloads one,
  // so what you typed in it stays.
  for (const v of views) if (url && !v.url) await navigate(v, url);
}
let firstTarget = null;

async function navigate(v, to) {
  v.url = to;
  await cdp.send("Page.navigate", { url: to }, v.session).catch((e) => (status = e.message));
}

function normalizeUrl(s) {
  s = s.trim();
  if (!s) return url;
  if (/^[a-z]+:/i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(s)) return (/^(localhost|127\.)/.test(s) ? "http://" : "https://") + s;
  return "https://www.google.com/search?q=" + encodeURIComponent(s);
}

// A page listing the dev servers that answer, for a browser that isn't in a column.
async function localPage() {
  let servers = [];
  try {
    const r = require("child_process").spawnSync(process.execPath, [path.join(__dirname, "detect.js")], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    servers = JSON.parse(r.stdout || "[]");
  } catch {}
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const cards = servers.map((x) => `<a href="${esc(x.url)}"><b>${esc(x.url.replace(/^https?:\/\//, ""))}</b><span>${esc(x.title || "")}</span></a>`).join("")
    || "<p>No dev server found on the usual ports (5173, 3000, 8080, …). Press Ctrl+L to type a URL.</p>";
  // The terminal's own colors when it told us (OSC 10/11), else light.
  const fg = termColors.fg || "#1d2330", bg = termColors.bg || "#f6f7f9";
  const html = `<!doctype html><meta charset="utf-8"><title>Local</title><style>
body{font:15px system-ui,sans-serif;margin:32px;color:${fg};background:${bg}}h1{font-size:18px;margin:0 0 16px}
a{display:block;padding:14px 16px;margin:0 0 10px;background:color-mix(in srgb,${fg} 4%,${bg});border:1px solid color-mix(in srgb,${fg} 14%,${bg});border-radius:10px;color:inherit;text-decoration:none}
a:hover{border-color:color-mix(in srgb,${fg} 45%,${bg})}b{display:block}span,p{color:color-mix(in srgb,${fg} 60%,${bg});font-size:13px}</style>
<h1>Local dev servers</h1>${cards}`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

function writeInfo() {
  const main = views.find((v) => v.slot === "main") || views[0];
  try {
    fs.writeFileSync(INFO_FILE, JSON.stringify({
      cdp: `http://127.0.0.1:${PORT}`, port: PORT, pid: process.pid, url: url.startsWith("data:") ? "local" : url, mode,
      target: main ? main.target : null, slot: Boolean(ARGS.slot), terminal: process.env.HC_TERMINAL_ID || null,
    }, null, 2));
  } catch {}
}

async function go(to) {
  url = normalizeUrl(to);
  for (const v of views) await navigate(v, url);
  drawBar();
  writeInfo();
}

// ---------- drawing ----------

function drawFrame(v, data) {
  const id = v.ids[v.flip];
  const old = v.ids[1 - v.flip];
  v.flip = 1 - v.flip;
  out(`${ESC}7${ESC}[${v.rect.row};${v.rect.col}H` + kitty(data, id, v.rect.cols, v.rect.rows) +
    `${ESC}_Ga=d,d=I,i=${old},q=2${ST}${ESC}8`);
}

function drawBar() {
  const rst = `${ESC}[0m`;
  bar = [];
  let x = 1;
  let s = "";
  const add = (text, action, style = "") => {
    const w = textWidth(text);
    if (action) bar.push({ from: x, to: x + w - 1, action });
    s += style + text + rst;
    x += w;
  };
  // Narrow panes get a compact bar, so it never wraps.
  const compact = term.cols < 72;
  add(compact ? " ☰ " : " ☰ Local ", "home", sgr(theme.button)); add(compact ? "" : " ");
  add(" ◀ ", "back", sgr(theme.nav)); add(" ▶ ", "forward", sgr(theme.nav)); add(compact ? " ⟳ " : "  ⟳  ", "reload", sgr(theme.button)); add(" ");
  const modes = compact
    ? [["fit", " Fit"], ["web", " Web"], ["mobile", " Mob"], ["both", " Both "]]
    : [["fit", " Fit "], ["web", " Web "], ["mobile", " Mobile "], ["both", " Both "]];
  const right = modes.map((m) => m[1]).join("").length + 1;
  const room = Math.max(4, term.cols - x - right - 1);
  let field, caretX = x;
  if (editing === null) {
    editView = null;
    field = fitEnd(url.startsWith("data:") ? "Local dev servers" : url, room);
  } else {
    // Keep the caret in view, with a cell after the text for the cursor.
    const chars = [...editing];
    const wOf = (a, b) => chars.slice(a, b).reduce((w, c) => w + cellWidth(c), 0);
    let first = 0;
    while (first < caret && wOf(first, caret) + (first ? 1 : 0) > room - 1) first++;
    let last = first, w = first ? 1 : 0;
    while (last < chars.length && w + cellWidth(chars[last]) <= room - 1) w += cellWidth(chars[last++]);
    const lead = first ? "…" : "";
    caretX = x + textWidth(lead + chars.slice(first, caret).join(""));
    field = lead + chars.slice(first, last).join("");
    editView = { x0: x + lead.length, first, chars };
  }
  const pad = " ".repeat(Math.max(0, room - textWidth(field)));
  if (editing !== null && selAll && field) {
    // The whole address selected, as a browser shows it when you click in.
    add(field, "edit", sgr(theme.editing) + `${ESC}[7m`);
    add(pad, "edit", sgr(theme.editing));
  } else add(field + pad, "edit", sgr(editing !== null ? theme.editing : theme.url));
  add(" ");
  for (const [m, label] of modes) add(label, "mode:" + m, sgr(mode === m ? theme.modeActive : theme.mode));
  out(`${ESC}7${ESC}[1;1H${ESC}[2K` + s + `${ESC}8`);
  drawStatus();
  drawFrames();
  // Every other draw saves and restores the cursor, so it stays here: the IME
  // draws what it is composing at the cursor.
  out(editing !== null ? `${ESC}[1;${caretX}H${ESC}[?25h` : `${ESC}[?25l`);
}

function drawStatus() {
  const info = `CDP http://127.0.0.1:${PORT}`;
  const msg = status ? ` · ${status}` : " · click to focus, scroll, type";
  const line = (info + msg).slice(0, term.cols - 1);
  out(`${ESC}7${ESC}[${term.rows};1H${ESC}[2K${sgr(theme.status)}${line}${ESC}[0m${ESC}8`);
}

// ---------- text width and Hangul ----------

// Cells a character takes: East Asian wide and fullwidth ones take two.
function cellWidth(ch) {
  const c = ch.codePointAt(0);
  if (c < 0x1100) return 1;
  return (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) || (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)) ? 2 : 1;
}
const textWidth = (t) => { let w = 0; for (const ch of t) w += cellWidth(ch); return w; };
// The end of t that fits in n cells, with "…" in front when cut.
function fitEnd(t, n) {
  if (textWidth(t) <= n) return t;
  const chars = [...t];
  let w = 1, i = chars.length;
  while (i > 0 && w + cellWidth(chars[i - 1]) <= n) w += cellWidth(chars[--i]);
  return "…" + chars.slice(i).join("");
}

// Some terminals hand the IME's keys over as single jamo (ㅎ ㅏ ㄴ) instead of
// syllables (한). joinJamo(prev, ch) gives what prev becomes with ch typed after it.
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
const VOWEL_PAIR = { "ㅗㅏ": "ㅘ", "ㅗㅐ": "ㅙ", "ㅗㅣ": "ㅚ", "ㅜㅓ": "ㅝ", "ㅜㅔ": "ㅞ", "ㅜㅣ": "ㅟ", "ㅡㅣ": "ㅢ" };
const FINAL_PAIR = { "ㄱㅅ": "ㄳ", "ㄴㅈ": "ㄵ", "ㄴㅎ": "ㄶ", "ㄹㄱ": "ㄺ", "ㄹㅁ": "ㄻ", "ㄹㅂ": "ㄼ", "ㄹㅅ": "ㄽ", "ㄹㅌ": "ㄾ", "ㄹㅍ": "ㄿ", "ㄹㅎ": "ㅀ", "ㅂㅅ": "ㅄ" };
const FINAL_SPLIT = Object.fromEntries(Object.entries(FINAL_PAIR).map(([k, v]) => [v, [...k]]));
const isJamo = (ch) => ch >= "ㄱ" && ch <= "ㅣ";
const syllable = (c, j, f = 0) => String.fromCharCode(0xac00 + (c * 21 + j) * 28 + f);
function joinJamo(prev, ch) {
  const isV = JUNG.includes(ch);
  const code = prev ? prev.charCodeAt(0) : 0;
  if (prev.length === 1 && code >= 0xac00 && code <= 0xd7a3) {
    const n = code - 0xac00, c = Math.floor(n / 588), j = Math.floor((n % 588) / 28), f = n % 28;
    if (!isV) {
      if (f === 0) { const fi = JONG.indexOf(ch); if (fi > 0) return syllable(c, j, fi); }
      else { const pair = FINAL_PAIR[JONG[f] + ch]; if (pair) return syllable(c, j, JONG.indexOf(pair)); }
      return prev + ch;
    }
    if (f === 0) { const pair = VOWEL_PAIR[JUNG[j] + ch]; return pair ? syllable(c, JUNG.indexOf(pair)) : prev + ch; }
    // A final followed by a vowel moves over to start the next syllable.
    const split = FINAL_SPLIT[JONG[f]];
    if (split) return syllable(c, j, JONG.indexOf(split[0])) + syllable(CHO.indexOf(split[1]), JUNG.indexOf(ch));
    const ci = CHO.indexOf(JONG[f]);
    return ci >= 0 ? syllable(c, j) + syllable(ci, JUNG.indexOf(ch)) : prev + ch;
  }
  if (isV && CHO.includes(prev)) return syllable(CHO.indexOf(prev), JUNG.indexOf(ch));
  if (isV && VOWEL_PAIR[prev + ch]) return VOWEL_PAIR[prev + ch];
  return prev + ch;
}

// The syllable being composed in the page, shown there as an IME composition.
let composing = "";
async function compose(ch) {
  const v = focusView || views[0];
  if (!v) return;
  const next = joinJamo(composing, ch);
  if (next.length > 1) await cdp.send("Input.insertText", { text: next.slice(0, -1) }, v.session).catch(() => {});
  composing = next.slice(-1);
  await cdp.send("Input.imeSetComposition", { text: composing, selectionStart: 1, selectionEnd: 1 }, v.session).catch(() => {});
}
async function commitComposing() {
  if (!composing) return;
  const v = focusView || views[0];
  const t = composing;
  composing = "";
  if (v) await cdp.send("Input.insertText", { text: t }, v.session).catch(() => {});
}

// ---------- input ----------

const KEYS = {
  "\r": ["Enter", 13, "\r"], "\x7f": ["Backspace", 8], "\b": ["Backspace", 8], "\t": ["Tab", 9],
  [`${ESC}[A`]: ["ArrowUp", 38], [`${ESC}[B`]: ["ArrowDown", 40], [`${ESC}[C`]: ["ArrowRight", 39], [`${ESC}[D`]: ["ArrowLeft", 37],
  [`${ESC}[H`]: ["Home", 36], [`${ESC}[F`]: ["End", 35], [`${ESC}[1~`]: ["Home", 36], [`${ESC}[4~`]: ["End", 35], [`${ESC}OH`]: ["Home", 36], [`${ESC}OF`]: ["End", 35], [`${ESC}[3~`]: ["Delete", 46],
  [`${ESC}[5~`]: ["PageUp", 33], [`${ESC}[6~`]: ["PageDown", 34], [ESC]: ["Escape", 27],
};

let focusView = null;
let buttons = 0;

function viewAt(col, row) {
  return views.find((v) => col >= v.rect.col && col < v.rect.col + v.rect.cols && row >= v.rect.row && row < v.rect.row + v.rect.rows);
}

function toPage(v, col, row) {
  // Cell centers → CSS px of that view.
  const x = ((col - v.rect.col + 0.5) * cellW()) / v.dsf;
  const y = ((row - v.rect.row + 0.5) * cellH()) / v.dsf;
  return { x: Math.max(0, Math.min(v.css.width - 1, x)), y: Math.max(0, Math.min(v.css.height - 1, y)) };
}

async function mouse(b, col, row, release) {
  if (!release) await commitComposing();
  if (row === 1 && !release && b < 32) {
    const hit = bar.find((r) => col >= r.from && col <= r.to);
    if (hit) return barAction(hit.action, col);
    return;
  }
  const v = viewAt(col, row) || (b & 32 ? focusView : null);
  if (!v) return;
  const p = toPage(v, col, row);
  const wheel = b & 64, motion = b & 32, btn = b & 3;
  if (wheel) {
    const dy = btn === 0 ? -120 : btn === 1 ? 120 : 0, dx = btn === 2 ? -120 : btn === 3 ? 120 : 0;
    return cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: dx, deltaY: dy }, v.session).catch(() => {});
  }
  const button = ["left", "middle", "right"][btn] || "none";
  if (motion) return cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: buttons ? button : "none", buttons }, v.session).catch(() => {});
  focusView = v;
  if (editing !== null) stopEdit(true);
  const bit = { left: 1, right: 2, middle: 4 }[button] || 0;
  buttons = release ? buttons & ~bit : buttons | bit;
  await cdp.send("Input.dispatchMouseEvent", {
    type: release ? "mouseReleased" : "mousePressed", x: p.x, y: p.y, button, buttons, clickCount: 1,
  }, v.session).catch(() => {});
}

async function barAction(action, col) {
  const v = focusView || views[0];
  if (action === "back" || action === "forward") {
    for (const w of views) {
      const h = await cdp.send("Page.getNavigationHistory", {}, w.session).catch(() => null);
      const e = h && h.entries[h.currentIndex + (action === "back" ? -1 : 1)];
      if (e) await cdp.send("Page.navigateToHistoryEntry", { entryId: e.id }, w.session).catch(() => {});
    }
  } else if (action === "home") {
    if (ARGS.slot) {
      // Back to the column's dev-server list; this browser keeps running behind it.
      require("child_process").spawn(process.execPath, [path.join(__dirname, "launch.js"), "--home"],
        { stdio: "ignore", windowsHide: true, detached: true }).unref();
    } else {
      await go(await localPage());
    }
  } else if (action === "reload") {
    for (const w of views) await cdp.send("Page.reload", {}, w.session).catch(() => {});
  } else if (action === "edit") {
    startEdit(col);
  } else if (action.startsWith("mode:")) {
    mode = action.slice(5);
    out(`${ESC}[2J`);
    await ensureViews();
    drawBar();
    writeInfo();
  }
  void v;
}

async function key(name, code, text, modifiers = 0) {
  await commitComposing();
  const v = focusView || views[0];
  if (!v) return;
  await cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code, text, modifiers }, v.session).catch(() => {});
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code, modifiers }, v.session).catch(() => {});
}

async function typeText(t) {
  const v = focusView || views[0];
  if (t) await commitComposing();
  if (v && t) await cdp.send("Input.insertText", { text: t }, v.session).catch(() => {});
}

let pending = "";
async function onInput(chunk) {
  pending += chunk.toString("utf8");
  while (pending) {
    let m;
    if ((m = /^\x1b\](1[01]);rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)(?:\x07|\x1b\\)/i.exec(pending))) {
      pending = pending.slice(m[0].length);
      const hex = (h) => h.slice(0, 2).padStart(2, "0");
      termColors[m[1] === "10" ? "fg" : "bg"] = "#" + hex(m[2]) + hex(m[3]) + hex(m[4]);
      continue;
    } else if ((m = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(pending))) {
      pending = pending.slice(m[0].length); // another OSC reply: not for the page
      continue;
    } else if ((m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(pending))) {
      pending = pending.slice(m[0].length);
      await mouse(+m[1], +m[2], +m[3], m[4] === "m");
    } else if ((m = /^\x1b\[8;(\d+);(\d+)t/.exec(pending))) {
      // The text area in cells. On Windows, Node's own columns/rows can be stale,
      // and clicks would land on the wrong place.
      pending = pending.slice(m[0].length);
      term.rows = +m[1]; term.cols = +m[2]; term.cellsKnown = true;
      resized();
    } else if ((m = /^\x1b\[4;(\d+);(\d+)t/.exec(pending))) {
      pending = pending.slice(m[0].length);
      term.pxH = +m[1]; term.pxW = +m[2];
      resized();
    } else if ((m = /^\x1b\[(?:\d+;)*\d*[A-Za-z~]/.exec(pending)) && pending.length > 1) {
      pending = pending.slice(m[0].length);
      const k = KEYS[m[0]];
      if (k && editing !== null) { editKey(k[0]); drawBar(); }
      else if (k) await key(k[0], k[1]);
    } else if (pending[0] === ESC && pending.length === 1) {
      pending = "";
      if (editing !== null) stopEdit(true); else await key("Escape", 27);
    } else {
      // Plain text up to the next escape.
      const end = pending.indexOf(ESC, 1);
      const text = end < 0 ? pending : pending.slice(0, end);
      pending = end < 0 ? "" : pending.slice(end);
      await plain(text);
    }
  }
}

// ---------- the URL field ----------
// Like a browser's: clicking in shows the address selected (typing replaces it, the
// arrows keep it), a click in the text puts the caret there, Home/End/arrows move
// it, and what you typed survives clicking away until you press Enter.

function startEdit(col) {
  if (editing === null) {
    if (draft) { editing = draft; selAll = false; }
    else { editing = url.startsWith("data:") ? "" : url; selAll = editing !== ""; }
    caret = [...editing].length;
  } else if (col !== undefined && editView) {
    selAll = false;
    let cx = editView.x0, i = editView.first;
    const chars = editView.chars;
    while (i < chars.length && cx + cellWidth(chars[i]) / 2 <= col) cx += cellWidth(chars[i++]);
    caret = i;
  }
  drawBar();
}

function stopEdit(keep) {
  draft = keep ? editing : "";
  editing = null;
  selAll = false;
  drawBar();
}

function editInsert(ch) {
  let chars = [...editing];
  if (selAll) { chars = []; caret = 0; selAll = false; }
  if (isJamo(ch) && caret > 0) {
    const joined = [...joinJamo(chars[caret - 1], ch)];
    chars.splice(caret - 1, 1, ...joined);
    caret += joined.length - 1;
  } else {
    chars.splice(caret, 0, ch);
    caret++;
  }
  editing = chars.join("");
}

function editKey(name) {
  const chars = [...editing];
  if (selAll) {
    selAll = false;
    if (name === "Backspace" || name === "Delete") { editing = ""; caret = 0; }
    else if (name === "ArrowLeft" || name === "Home") caret = 0;
    else caret = chars.length;
    return;
  }
  if (name === "ArrowLeft") caret = Math.max(0, caret - 1);
  else if (name === "ArrowRight") caret = Math.min(chars.length, caret + 1);
  else if (name === "Home") caret = 0;
  else if (name === "End") caret = chars.length;
  else if (name === "Backspace" && caret > 0) { chars.splice(caret - 1, 1); caret--; editing = chars.join(""); }
  else if (name === "Delete" && caret < chars.length) { chars.splice(caret, 1); editing = chars.join(""); }
}

async function plain(text) {
  // Typing into the URL bar.
  if (editing !== null) {
    for (const ch of text) {
      if (ch === "\r") {
        const to = editing;
        stopEdit(false);
        if (to.trim()) await go(to);
        return;
      }
      if (ch === "\x7f" || ch === "\b") editKey("Backspace");
      else if (ch === "\x15") { editing = ""; caret = 0; selAll = false; } // ctrl+U
      else if (ch === "\x0c" || ch === "\x01") { selAll = true; caret = [...editing].length; } // ctrl+L, ctrl+A
      else if (ch >= " ") editInsert(ch);
    }
    return drawBar();
  }
  let run = "";
  const flush = async () => { if (run) { await typeText(run); run = ""; } };
  for (const ch of text) {
    const k = KEYS[ch];
    const c = ch.charCodeAt(0);
    if (isJamo(ch)) { await flush(); await compose(ch); }
    else if (composing && (ch === "\x7f" || ch === "\b")) {
      composing = "";
      const v = focusView || views[0];
      if (v) await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 }, v.session).catch(() => {});
    }
    else if (k) { await flush(); await key(k[0], k[1], k[2]); }
    else if (c === 12) { await flush(); startEdit(); } // ctrl+L: edit the URL
    else if (c === 18) { await flush(); await barAction("reload"); } // ctrl+R
    else if (c > 0 && c < 27) { await flush(); const L = String.fromCharCode(c + 64); await key(L.toLowerCase(), L.charCodeAt(0), undefined, process.platform === "darwin" ? 4 : 2); }
    else run += ch;
  }
  await flush();
}

// ---------- lifecycle ----------

let resizeTimer = null;
let laidOut = "";
function resized() {
  if (!term.cellsKnown) {
    term.cols = process.stdout.columns || term.cols;
    term.rows = process.stdout.rows || term.rows;
  }
  clearTimeout(resizeTimer);
  if (!cdp) return; // the first answer comes before Chrome is up; main() lays out then
  resizeTimer = setTimeout(async () => {
    const now = `${term.cols}x${term.rows}/${term.pxW}x${term.pxH}`;
    if (now === laidOut) return;
    laidOut = now;
    out(`${ESC}[2J`);
    await ensureViews().catch((e) => (status = e.message));
    drawBar();
  }, 120);
}
// Moving the block or the window doesn't always reach us as a resize: ask again now and then.
const askSize = () => out(`${ESC}[14t${ESC}[18t`);

// Windows: Node's raw mode reads console key records only, so the mouse reports
// the terminal sends (turned into mouse records by the console) never arrive.
// With ENABLE_VIRTUAL_TERMINAL_INPUT on the shared console input buffer they
// stay escape sequences, like keys. A child sharing our console sets it.
function vtInput() {
  const ps = `
$sig = '[DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int n);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(System.IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(System.IntPtr h, uint m);'
$k = Add-Type -MemberDefinition $sig -Name K -Namespace LB -PassThru
$h = $k::GetStdHandle(-10); $m = 0
if ($k::GetConsoleMode($h, [ref]$m)) {
  # + VIRTUAL_TERMINAL_INPUT (0x200), - QUICK_EDIT (0x40, it eats clicks), - MOUSE_INPUT (0x10)
  $n = (($m -bor 0x200 -bor 0x80) -band (-bnot 0x40)) -band (-bnot 0x10)
  [void]$k::SetConsoleMode($h, $n); exit 0 } else { exit 1 }`;
  const r = require("child_process").spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps],
    { stdio: ["inherit", "ignore", "ignore"], windowsHide: true, timeout: 15000 });
  if (r.status !== 0) status = "could not turn on mouse input";
}

async function main() {
  out(`${ESC}[?1049h${ESC}[?25l${ESC}[2J${ESC}]0;Browser${ESC}\\`);
  out(`${ESC}[?1000h${ESC}[?1002h${ESC}[?1006h`);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  if (process.platform === "win32") vtInput();
  const log = ARGS.debug ? path.join(STATE, "input.log") : null;
  process.stdin.on("data", (d) => {
    if (log) fs.appendFileSync(log, JSON.stringify(d.toString("utf8")) + "\n");
    onInput(d).catch((e) => { status = e.message; drawStatus(); });
  });
  process.stdout.on("resize", () => { askSize(); resized(); });
  setInterval(askSize, 1500);
  askSize(); // the text area in pixels and cells; answered on stdin
  out(`${ESC}]10;?${ESC}\\${ESC}]11;?${ESC}\\`); // its colors, for the list page

  const { chrome, version } = await startChrome();
  const cleanup = () => {
    try { chrome.kill(); } catch {}
    try { if (JSON.parse(fs.readFileSync(INFO_FILE, "utf8")).pid === process.pid) fs.unlinkSync(INFO_FILE); } catch {}
    if (ARGS.slot) try { require("child_process").spawnSync(process.execPath, [path.join(__dirname, "launch.js"), "--unbind", ...(process.env.HC_TERMINAL_ID ? [`--only=${process.env.HC_TERMINAL_ID}`] : [])], { stdio: "ignore", windowsHide: true }); } catch {} out(`${ESC}[?1000l${ESC}[?1002l${ESC}[?1006l${ESC}[?25h${ESC}[?1049l`); };
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));
  chrome.on("exit", () => { status = "Chrome exited"; drawStatus(); setTimeout(() => process.exit(1), 1500); });

  cdp = new Cdp(version.webSocketDebuggerUrl);
  await cdp.open();
  const targets = await cdp.send("Target.getTargets");
  firstTarget = targets.targetInfos.find((t) => t.type === "page")?.targetId || null;

  cdp.on((msg) => {
    const v = views.find((x) => x.session === msg.sessionId);
    if (!v) return;
    if (msg.method === "Page.screencastFrame") {
      cdp.send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }, v.session).catch(() => {});
      drawFrame(v, msg.params.data);
    } else if (msg.method === "Page.frameNavigated" && !msg.params.frame.parentId) {
      v.url = msg.params.frame.url;
      if (v === (focusView || views[0])) { url = v.url; drawBar(); writeInfo(); }
    }
  });

  await new Promise((r) => setTimeout(r, 150)); // let the pixel size answer arrive
  if (!url) url = await localPage();
  await ensureViews();
  writeInfo();
  laidOut = `${term.cols}x${term.rows}/${term.pxW}x${term.pxH}`;
  drawBar();

  // Links opened from elsewhere (launch.js) arrive through this file.
  let last = "";
  setInterval(async () => {
    if (loadConfig()) { laidOut = ""; out(`${ESC}[2J`); await ensureViews().catch(() => {}); drawBar(); }
    let s = "";
    try { s = fs.readFileSync(OPEN_FILE, "utf8"); } catch { return; }
    if (s && s !== last) {
      last = s;
      const [to, , m] = s.split("\n");
      if (m && ["fit", "web", "mobile", "both"].includes(m.trim()) && m.trim() !== mode) barAction("mode:" + m.trim());
      if (to) go(to);
    }
  }, 400);
  try { last = fs.readFileSync(OPEN_FILE, "utf8"); } catch {}
}

main().catch((e) => {
  out(`${ESC}[?1049l\r\nlive-browser: ${e.message}\r\n`);
  setTimeout(() => process.exit(1), 5000);
});
