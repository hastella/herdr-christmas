// The default look of the browser's bar and device frames: SGR codes, "" for
// plain. Overridden by "theme" in <state>/config.json (`live-browser config`).
"use strict";
exports.THEME_DEFAULTS = {
  button: "1", // ☰ Local and ⟳
  nav: "", // ◀ ▶
  url: "",
  editing: "4", // the URL while you type it
  mode: "2", // Fit Web Mobile Both
  modeActive: "7;1", // the current one
  status: "2", // the last row
  frame: "2", // device outlines
  label: "", // "Desktop · 1280px", "iPhone · 390×844"
  dots: ["31", "33", "32"], // the window's three dots
  homeBar: "1", // the phone's home bar
};

exports.LOOK_DEFAULTS = { frames: true, colorScheme: "page" };
