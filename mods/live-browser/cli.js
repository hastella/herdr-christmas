#!/usr/bin/env node
// live-browser: a real Chromium inside a Herdr pane, on Windows.
// Run `live-browser help` for the commands.

"use strict";
// Node 20 has WebSocket behind a flag: run again with it.
if (typeof WebSocket === "undefined") {
  const r = require("child_process").spawnSync(process.execPath, ["--experimental-websocket", ...process.argv.slice(1)], { stdio: "inherit" });
  process.exit(r.status === null ? 1 : r.status);
}
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawnSync } = require("child_process");

const VERSION = require("./package.json").version;
const STATE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache"), "herdr-live-browser");
const INFO_FILE = path.join(STATE, "cdp.json");
const REPO = "hastella/herdr-live-browser";

const HELP = `live-browser ${VERSION}: a real Chromium inside a Herdr pane

  live-browser                     open the browser (a list of local dev servers)
  live-browser open <url>          open a URL (starts the browser if needed)
      --split=right|down             where a new browser goes (default: the
                                     layout's browser column, else a split right)
      --tab                          in a new tab instead
      --mode=fit|web|mobile|both     how the page is shown
  live-browser ls                  the running browser: pid, URL, mode, CDP
  live-browser close               close it
  live-browser setup [--column]    add Ctrl+click on localhost links to the shown
                                   layout; --column also adds a browser column
  live-browser action <command>    drive the page (for agents), see below
  live-browser config              how the bar and device frames look (follows your
                                   Herdr theme by default); config set <key> <value>,
                                   config reset
  live-browser upgrade             install the latest version
  live-browser version

Actions (the page you see; refs come from snapshot):
  snapshot                 visible text and interactive elements as @e1, @e2, ...
  click <@ref|selector>    click it (real mouse events)
  fill <@ref|selector> <text>
  type <text>              type into the focused element
  press <key>              Enter, Tab, Escape, ArrowDown, Backspace, ...
  hover <@ref|selector>
  scroll <up|down> [px]
  goto <url> | back | forward | reload
  get <url|title|text> [selector]
  eval <javascript>
  screenshot [file.png]
  wait <ms|selector>

CDP: http://127.0.0.1:9333 (Playwright: chromium.connectOverCDP).`;

// ---------- helpers ----------

function info() {
  try {
    const i = JSON.parse(fs.readFileSync(INFO_FILE, "utf8"));
    process.kill(i.pid, 0);
    return i;
  } catch { return null; }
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

function fail(msg) { console.error("live-browser: " + msg); process.exit(1); }

function launch(args) {
  const r = spawnSync(process.execPath, [path.join(__dirname, "launch.js"), ...args], { encoding: "utf8", windowsHide: true });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return r.status || 0;
}

// One CDP connection to the page shown in the browser's main view.
async function page() {
  const i = info();
  if (!i) fail("no browser is running. Start one with `live-browser open <url>`.");
  const list = await getJson(`${i.cdp}/json/list`);
  const t = list.find((x) => x.id === i.target) || list.find((x) => x.type === "page");
  if (!t) fail("the browser has no page");
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("could not connect to the page")); });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const { res, rej } = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

// Refs are data-lb-ref attributes that snapshot puts on interactive elements.
const target = (s) => (s.startsWith("@") ? `[data-lb-ref="${s.slice(1)}"]` : s);

async function center(p, sel) {
  const r = await p.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(target(sel))});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })()`);
  if (!r) fail(`nothing matches ${sel}${sel.startsWith("@") ? " (run snapshot again: refs change when the page does)" : ""}`);
  return r;
}

const KEYS = {
  Enter: [13, "\r"], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], Space: [32, " "],
  ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34],
};

async function press(p, name) {
  const parts = name.split("+");
  const key = parts.pop();
  const mods = parts.reduce((m, k) => m | ({ Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Shift: 8 }[k] || 0), 0);
  const [code, text] = KEYS[key] || [key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0, key.length === 1 && !mods ? key : undefined];
  const base = { key: key === "Space" ? " " : key, windowsVirtualKeyCode: code, modifiers: mods };
  await p.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, text });
  await p.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

const SNAPSHOT = `(() => {
  document.querySelectorAll("[data-lb-ref]").forEach((e) => e.removeAttribute("data-lb-ref"));
  const seen = (el) => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return b.width > 0 && b.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const name = (el) => (el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.alt || "").trim().replace(/\\s+/g, " ").slice(0, 80);
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[contenteditable=true],summary';
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (!seen(el)) continue;
    const ref = "e" + ++n;
    el.setAttribute("data-lb-ref", ref);
    const role = el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "INPUT" ? (el.type || "text") + " input" : el.tagName.toLowerCase());
    const extra = el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? (el.value ? " value=" + JSON.stringify(el.value.slice(0, 60)) : "") : "";
    out.push("@" + ref + " " + role + " " + JSON.stringify(name(el)) + extra);
  }
  const text = document.body ? document.body.innerText.trim().replace(/\\n{3,}/g, "\\n\\n").slice(0, 4000) : "";
  return "# " + document.title + "\\n" + location.href + "\\n\\n## Interactive\\n" + out.join("\\n") + "\\n\\n## Text\\n" + text;
})()`;

async function action(args) {
  const [cmd, ...rest] = args;
  if (!cmd) fail("action needs a command; see `live-browser help`");
  const p = await page();
  const mouse = async (type, pt, extra = {}) => p.send("Input.dispatchMouseEvent", { type, x: pt.x, y: pt.y, ...extra });
  try {
    switch (cmd) {
      case "snapshot": console.log(await p.evaluate(SNAPSHOT)); break;
      case "click": {
        const pt = await center(p, rest[0] || fail("click needs a ref or selector"));
        await mouse("mouseMoved", pt);
        await mouse("mousePressed", pt, { button: "left", buttons: 1, clickCount: 1 });
        await mouse("mouseReleased", pt, { button: "left", buttons: 0, clickCount: 1 });
        console.log("clicked " + rest[0]);
        break;
      }
      case "hover": await mouse("mouseMoved", await center(p, rest[0] || fail("hover needs a ref or selector"))); console.log("hovering " + rest[0]); break;
      case "fill": {
        const sel = rest[0] || fail("fill needs a ref or selector and text");
        const pt = await center(p, sel);
        await mouse("mousePressed", pt, { button: "left", buttons: 1, clickCount: 1 });
        await mouse("mouseReleased", pt, { button: "left", buttons: 0, clickCount: 1 });
        await p.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(target(sel))}); el.focus(); if ("value" in el) el.select(); else document.execCommand("selectAll"); })()`);
        await p.send("Input.insertText", { text: rest.slice(1).join(" ") });
        console.log("filled " + sel);
        break;
      }
      case "type": await p.send("Input.insertText", { text: rest.join(" ") }); console.log("typed"); break;
      case "press": await press(p, rest[0] || fail("press needs a key")); console.log("pressed " + rest[0]); break;
      case "scroll": {
        const px = Number(rest[1]) || 600;
        const dy = rest[0] === "up" ? -px : px;
        const vp = await p.evaluate("({ x: innerWidth / 2, y: innerHeight / 2 })");
        await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: vp.x, y: vp.y, deltaX: 0, deltaY: dy });
        console.log("scrolled " + (dy < 0 ? "up " : "down ") + Math.abs(dy));
        break;
      }
      case "goto": case "open": {
        const to = rest[0] || fail("goto needs a URL");
        await p.send("Page.navigate", { url: /^[a-z]+:/i.test(to) ? to : (/^(localhost|127\.)/.test(to) ? "http://" : "https://") + to });
        console.log("going to " + to);
        break;
      }
      case "back": case "forward": {
        const h = await p.send("Page.getNavigationHistory");
        const e = h.entries[h.currentIndex + (cmd === "back" ? -1 : 1)];
        if (!e) fail("no page " + cmd);
        await p.send("Page.navigateToHistoryEntry", { entryId: e.id });
        console.log(e.url);
        break;
      }
      case "reload": await p.send("Page.reload"); console.log("reloaded"); break;
      case "get": {
        const what = rest[0];
        if (what === "url") console.log(await p.evaluate("location.href"));
        else if (what === "title") console.log(await p.evaluate("document.title"));
        else if (what === "text") console.log(await p.evaluate(rest[1]
          ? `document.querySelector(${JSON.stringify(target(rest[1]))})?.innerText ?? ""` : "document.body.innerText"));
        else fail("get url | title | text [selector]");
        break;
      }
      case "eval": {
        const v = await p.evaluate(rest.join(" ") || fail("eval needs JavaScript"));
        console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
        break;
      }
      case "screenshot": {
        const file = path.resolve(rest[0] || `live-browser-${Date.now()}.png`);
        const r = await p.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(file, Buffer.from(r.data, "base64"));
        console.log(file);
        break;
      }
      case "wait": {
        const arg = rest[0] || "1000";
        if (/^\d+$/.test(arg)) await new Promise((r) => setTimeout(r, Number(arg)));
        else {
          const until = Date.now() + 15000;
          while (!(await p.evaluate(`!!document.querySelector(${JSON.stringify(target(arg))})`))) {
            if (Date.now() > until) fail("timed out waiting for " + arg);
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        console.log("ok");
        break;
      }
      default: fail(`unknown action ${cmd}; see \`live-browser help\``);
    }
  } catch (e) {
    fail(e.message);
  } finally {
    p.close();
  }
}

async function close() {
  const i = info();
  if (!i) return console.log("no browser is running");
  try {
    const v = await getJson(`${i.cdp}/json/version`);
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((res) => { ws.onopen = res; ws.onerror = res; });
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    await new Promise((r) => setTimeout(r, 400));
  } catch {}
  try { process.kill(i.pid); } catch {}
  console.log("closed");
}

// Ctrl+click on local URLs, and optionally a browser column, in the shown layout.
function setup(args) {
  const home = process.env.HERDR_APP_HOME || path.resolve(__dirname, "..", "..");
  let status;
  try { status = JSON.parse(spawnSync("herdr-app", ["status"], { encoding: "utf8", windowsHide: true }).stdout); } catch {}
  if (!status || !status.layout) fail("Herdr isn't running (herdr-app status found no window)");
  const file = path.join(home, "layouts", `${status.layout}.json`);
  const tree = JSON.parse(fs.readFileSync(file, "utf8"));
  const backup = `${file}.before-live-browser`;
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  const handlers = tree.link_handlers || [];
  if (!handlers.includes("live-browser")) tree.link_handlers = [...handlers, "live-browser"];
  const has = (n) => n.id === "browser-stack" || (n.children || []).some(has);
  let column = "";
  if (args.includes("--column")) {
    if (has(tree)) column = "already there";
    else if (tree.type !== "row") column = "skipped: the layout's root isn't a row";
    else {
      tree.children.push({
        id: "browser-column", type: "column", size: { px: 560 }, min: 360, max: 1100, background: "chrome",
        children: [{
          id: "browser-stack", type: "stack", active: "browser-launcher", size: { weight: 1 }, min: 240,
          children: [{ id: "browser-launcher", type: "block", content: { mod: "live-browser" } }],
        }],
      });
      column = "added on the right";
    }
  }
  fs.writeFileSync(file, JSON.stringify(tree, null, 2) + "\n");
  console.log(`layout ${status.layout}: Ctrl+click on localhost links opens them here${column ? `; browser column ${column}` : ""}`);
  console.log(`backup: ${backup}`);
}

// How the bar and frames look. Keys: frames (on/off), colorScheme
// (page | light | dark: what pages see as prefers-color-scheme), and
// theme.<part> = an SGR code ("1", "2", "38;5;244", "38;2;82;112;143", "" plain).
function config(args) {
  const { THEME_DEFAULTS, LOOK_DEFAULTS } = require("./look.js");
  const file = path.join(STATE, "config.json");
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const [sub, key, ...rest] = args;
  if (sub === "reset") { try { fs.unlinkSync(file); } catch {} return console.log("back to the defaults"); }
  if (sub === "set") {
    if (!key || !rest.length) fail("config set <key> <value>, e.g. config set theme.frame \"38;5;244\"");
    const value = rest.join(" ");
    if (key === "frames") c.frames = !/^(off|false|no|0)$/i.test(value);
    else if (key === "colorScheme") {
      if (!["page", "light", "dark"].includes(value)) fail("colorScheme is page, light or dark");
      c.colorScheme = value;
    } else if (key.startsWith("theme.") && key.slice(6) in THEME_DEFAULTS) {
      const part = key.slice(6);
      const v = part === "dots" ? value.split(/[ ,]+/) : value;
      const codes = Array.isArray(v) ? v : [v];
      if (codes.some((x) => x && !/^\d+(;\d+)*$/.test(x))) fail("a theme value is an SGR code like 1, 2, 31, 38;5;244 or 38;2;82;112;143");
      c.theme = { ...(c.theme || {}), [part]: v };
    } else fail(`unknown key ${key}; keys: frames, colorScheme, ${Object.keys(THEME_DEFAULTS).map((k) => "theme." + k).join(", ")}`);
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n");
  } else if (sub) fail("config, config set <key> <value>, or config reset");
  const merged = { ...LOOK_DEFAULTS, ...c, theme: { ...THEME_DEFAULTS, ...(c.theme || {}) } };
  const show = (code) => (Array.isArray(code) ? code.map(show).join(" ") : `\x1b[${code || 0}m${code || "plain"}\x1b[0m`);
  console.log(`${file}\n\nframes       ${merged.frames ? "on" : "off"}\ncolorScheme  ${merged.colorScheme}`);
  for (const [k, v] of Object.entries(merged.theme)) console.log(`theme.${k.padEnd(11)} ${show(v)}`);
}

function upgrade() {
  const cmd = `irm https://raw.githubusercontent.com/${REPO}/main/install.ps1 | iex`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd], { stdio: "inherit" });
  process.exit(r.status || 0);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case undefined: return process.exit(launch([]));
    case "open": return process.exit(launch(rest));
    case "ls": {
      const i = info();
      if (!i) return console.log("no browser is running");
      return console.log(`pid ${i.pid}  ${i.slot ? "column" : "pane"}  ${i.mode}  ${i.url}\nCDP ${i.cdp}`);
    }
    case "close": return close();
    case "action": return action(rest);
    case "setup": return setup(rest);
    case "config": return config(rest);
    case "upgrade": return upgrade();
    case "version": case "--version": case "-v": return console.log(VERSION);
    case "help": case "--help": case "-h": return console.log(HELP);
    default:
      // `live-browser localhost:5173` opens it too.
      if (cmd.startsWith("--") || /[.:/]/.test(cmd)) return process.exit(launch([cmd, ...rest]));
      fail(`unknown command ${cmd}; see \`live-browser help\``);
  }
}

main().catch((e) => fail(e.message));
