// Opens a URL in the live browser. A running browser gets it; otherwise one
// starts: in the shown layout's browser column if it has one, else in a pane
// split beside the focused one (or wherever --split / --tab say).
//
//   node launch.js [url] [--mode=fit|web|mobile|both] [--split=right|down] [--tab]
//   node launch.js --home     show the column's dev-server list
//   node launch.js --unbind   the column's browser exited: show the list
//
// Used by the column's list (main.js), the link handler (link.js) and the
// `live-browser` command (cli.js), which agents call too.

"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const NAME = "live-browser";
const SLOT = "browser-slot";
const STACK = "browser-stack";
const APP_HOME = process.env.HERDR_APP_HOME || path.resolve(__dirname, "..", "..");
const STATE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache"), "herdr-live-browser");
const INFO_FILE = path.join(STATE, "cdp.json");
const BROWSER = path.join(__dirname, "browser.js");
// Node 20 has WebSocket behind a flag; 22 and later have it built in.
const WS_FLAG = typeof WebSocket === "undefined" ? ["--experimental-websocket"] : [];

const argv = process.argv.slice(2);
const flag = (name) => {
  const a = argv.find((x) => x === `--${name}` || x.startsWith(`--${name}=`));
  return a === undefined ? undefined : a.includes("=") ? a.slice(a.indexOf("=") + 1) : true;
};
const url = argv.find((a) => !a.startsWith("--")) || "";
// Options browser.js understands; the rest are for this script.
const passOn = argv.filter((a) => /^--(mode|port|scale|debug)=/.test(a));

// Without HC_TERMINAL_ID the browser is nobody's child: it stays when the
// terminal that opened it closes, and isn't listed under that agent.
const env = { ...process.env };
delete env.HC_TERMINAL_ID;
const quiet = { encoding: "utf8", windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"], timeout: 15000 };
const hc = (args) => JSON.parse(execFileSync("hc", [args[0], "--json", ...args.slice(1)], quiet));
const app = (cmd, args) => {
  const out = execFileSync("herdr-app", ["do", cmd, JSON.stringify(args)], quiet);
  try { return JSON.parse(out); } catch { return {}; }
};

function info() {
  try {
    const i = JSON.parse(fs.readFileSync(INFO_FILE, "utf8"));
    process.kill(i.pid, 0); // throws when it's gone
    return i;
  } catch { return null; }
}

function columnTerminal() {
  try {
    const t = hc(["get", NAME]);
    return t.state === "live" ? t.address : null;
  } catch { return null; }
}

function shownLayoutHasColumn() {
  try {
    const status = JSON.parse(execFileSync("herdr-app", ["status"], quiet));
    const tree = JSON.parse(fs.readFileSync(path.join(APP_HOME, "layouts", `${status.layout}.json`), "utf8"));
    const find = (n) => (n.id === STACK && n.type === "stack") || (n.children || []).some(find);
    return find(tree);
  } catch { return false; }
}

// Every layout with a browser-stack shows the browser's terminal in it, as the
// stack's browser-slot child; without one (it exited) the stack shows its
// browser-launcher view. Herdr drops a terminal block once its terminal ends,
// which is why the launcher lives beside it rather than in its place.
// `only`: a browser that exits takes out only its own terminal; a newer one may
// be in the slot already.
function bind(address, only) {
  const dir = path.join(APP_HOME, "layouts");
  let files = [];
  let changed = false;
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch {}
  for (const f of files) {
    const file = path.join(dir, f);
    let tree;
    try { tree = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    const before = JSON.stringify(tree);
    const walk = (n) => {
      const mine = !only || (n.children || []).some((c) => c.id === SLOT && c.content?.terminal === only);
      if (n.id === STACK && n.type === "stack" && mine) {
        const others = (n.children || []).filter((c) => c.id !== SLOT);
        n.children = address ? [...others, { id: SLOT, type: "block", content: { terminal: address } }] : others;
        n.active = address ? SLOT : others[0]?.id;
      }
      (n.children || []).forEach(walk);
    };
    walk(tree);
    if (JSON.stringify(tree) !== before) { fs.writeFileSync(file, JSON.stringify(tree, null, 2) + "\n"); changed = true; }
  }
  if (!address && !changed) return;
  // Herdr picks up the file a moment later; selecting a child it doesn't have
  // yet does nothing. Select after it has, and once more to be sure.
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  if (changed) sleep(600);
  showInColumn(address ? SLOT : "browser-launcher");
  if (changed) { sleep(900); showInColumn(address ? SLOT : "browser-launcher"); }
}

// The shown stack child is also remembered as a click; say which one to show.
function showInColumn(child) {
  try { app("layout.select", { stack: STACK, child }); } catch { /* no column in the shown layout */ }
}

function main() {
  if (argv[0] === "--unbind") { const o = flag("only"); return bind(null, o === true ? undefined : o); }
  if (argv[0] === "--home") return showInColumn("browser-launcher");

  fs.mkdirSync(STATE, { recursive: true });
  const mode = flag("mode");
  // A running browser watches this file; a new one gets the URL as its argument.
  if (url || mode) fs.writeFileSync(path.join(STATE, "open.txt"), `${url}\n${Date.now()}\n${mode === true ? "" : mode || ""}`);

  const running = info();
  if (running) {
    if (running.slot) { const t = columnTerminal(); if (t) bind(t); }
    return { where: running.slot ? "column" : "pane", pid: running.pid, url: url || running.url, cdp: running.cdp };
  }

  const split = flag("split");
  const tab = flag("tab");
  const command = [process.execPath, ...WS_FLAG, BROWSER, ...(url ? [url] : []), ...passOn];
  if (!split && !tab && shownLayoutHasColumn()) {
    const r = hc(["run", "--bg", "--name", NAME, "--outlive-parent", "--cwd", os.homedir(), ...command, "--slot"]);
    const address = r.address || r.terminal?.address;
    if (!address) throw new Error("could not start the browser");
    bind(address);
    return { where: "column", terminal: address, url };
  }
  if (tab) {
    app("tab.new", { name: "Browser", argv: command, focus: true });
    return { where: "tab", url };
  }
  const direction = split === "down" ? "down" : "right";
  app("pane.split", { direction, argv: command });
  return { where: "pane", direction, url };
}

try {
  const r = main();
  if (r) console.log(JSON.stringify(r));
} catch (e) {
  console.error("live-browser: " + (e.stderr ? String(e.stderr).trim() : e.message));
  process.exit(1);
}
