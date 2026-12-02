// Opens a URL in the live browser: starts it if it isn't running, points the
// layout's `browser-slot` block at its terminal, then hands it the URL.
//
//   node launch.js [url]     open (no url: just show the running browser)
//   node launch.js --home    show the dev-server list instead
//
// Used by the slot view (main.js), the link handler (link.js), and agents:
// `node ~/.config/herdr-app/mods/live-browser/launch.js http://localhost:5173`.

"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const NAME = "live-browser";
const SLOT = "browser-slot";
const STACK = "browser-stack";
const APP_HOME = path.resolve(__dirname, "..", "..");
const STATE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache"), "herdr-live-browser");
const url = process.argv[2] === "--unbind" ? "" : process.argv[2] || "";

// Without HC_TERMINAL_ID the browser is nobody's child: it stays when the
// terminal that opened it closes, and isn't listed under that agent.
const env = { ...process.env };
delete env.HC_TERMINAL_ID;
const hc = (args) => JSON.parse(execFileSync("hc", [args[0], "--json", ...args.slice(1)], { encoding: "utf8", windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] }));

function running() {
  try {
    const t = hc(["get", NAME]);
    return t.state === "live" ? t.address : null;
  } catch { return null; }
}

function start() {
  const r = hc([
    "run", "--bg", "--name", NAME, "--outlive-parent", "--cwd", os.homedir(),
    process.execPath, "--experimental-websocket", path.join(__dirname, "browser.js"), url || "about:blank", ...process.argv.slice(3),
  ]);
  return r.address || r.terminal?.address;
}

// Every layout with a browser-stack shows the browser's terminal in it, as the
// stack's browser-slot child; without one (it exited) the stack shows its
// browser-launcher view. Herdr drops a terminal block once its terminal ends,
// which is why the launcher lives beside it rather than in its place.
function bind(address) {
  const dir = path.join(APP_HOME, "layouts");
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const file = path.join(dir, f);
    let tree;
    try { tree = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
    const before = JSON.stringify(tree);
    const walk = (n) => {
      if (n.id === STACK && n.type === "stack") {
        const others = (n.children || []).filter((c) => c.id !== SLOT);
        n.children = address ? [...others, { id: SLOT, type: "block", content: { terminal: address } }] : others;
        n.active = address ? SLOT : others[0]?.id;
      }
      (n.children || []).forEach(walk);
    };
    walk(tree);
    if (JSON.stringify(tree) !== before) fs.writeFileSync(file, JSON.stringify(tree, null, 2) + "\n");
  }
  // The shown stack child is also remembered as a click; say which one to show.
  try {
    execFileSync("herdr-app", ["do", "layout.select", JSON.stringify({ stack: STACK, child: address ? SLOT : "browser-launcher" })],
      { stdio: "ignore", windowsHide: true, timeout: 5000 });
  } catch { /* Herdr not running, or the shown layout has no browser column */ }
}

if (process.argv[2] === "--unbind") { bind(null); process.exit(0); }
if (process.argv[2] === "--home") {
  // Show the dev-server list; the browser keeps running and comes back on the next open.
  try {
    execFileSync("herdr-app", ["do", "layout.select", JSON.stringify({ stack: STACK, child: "browser-launcher" })],
      { stdio: "ignore", windowsHide: true, timeout: 5000 });
  } catch {}
  process.exit(0);
}

fs.mkdirSync(STATE, { recursive: true });
// The running browser watches this file; a fresh one gets the URL as its argument.
if (url) fs.writeFileSync(path.join(STATE, "open.txt"), `${url}\n${Date.now()}`);
const address = running() || start();
if (!address) { console.error("live-browser: could not start"); process.exit(1); }
bind(address);
console.log(JSON.stringify({ terminal: address, url }));
