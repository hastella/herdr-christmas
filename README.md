# herdr-christmas

A light Christmas layout for [Herdr](https://herdr.dev): glowing bulbs across the top, a twinkling tree in the sidebar, and a parade of a bichon in a Santa hat, Rudolph and Santa along the bottom. The left sidebar lists agents by project folder, with the sub-agents each one started (planner → developer → qa) nested under it. The right-hand column is a real Chromium showing your dev server as a desktop page, a phone, or both (the desktop over the phone), so every change an agent makes shows up right away.

![Herdr Christmas](preview.png)

## Install

1. Copy `layouts/christmas.json` to `~/.config/herdr-app/layouts/`.
2. Copy `themes/christmas.json` to `~/.config/herdr-app/themes/`.
3. Copy each folder in `mods/` to `~/.config/herdr-app/mods/` (`xmas-lights`, `xmas-tree`, `xmas-parade`, `project-tree`, `live-browser`).
4. Check the mods and switch:

   ```sh
   herdr-app check ~/.config/herdr-app/mods/xmas-parade
   herdr-app check ~/.config/herdr-app/mods/live-browser
   herdr-app do layout.switch --name christmas
   ```

`ctrl-shift-l` switches back to your own layout. Deleting the files removes it.

## The browser column

The browser is [herdr-live-browser](https://github.com/hastella/herdr-live-browser), included here; install it on its own for the `live-browser` command (agent actions, `upgrade`).

- Needs Node 20+ and Chrome or Edge (set `LIVE_BROWSER_CHROME` to its path if it isn't found). It draws with the Kitty graphics protocol, which Herdr terminals support, and works on Windows.
- The column lists the dev servers answering on the usual ports (5173, 3000, 8080, …). Click one to open it, or Ctrl+click a `localhost` URL in any terminal.
- The bar: **☰ Local** goes back to the server list (the browser keeps running; **Back to browser** returns to it), ◀ ▶ ⟳, the URL, and **Fit / Web / Mobile / Both**. In the column, **Both** stacks the desktop over the phone so they fill it.
- The URL works like a browser's: click it or press Ctrl+L and the address shows selected, so typing replaces it; the arrows, Home, End or a click put the caret where you want to edit, and what you typed is still there if you click away and back.
- Click, scroll and type in the page as usual, Korean and other IME input included.
- Agents can open pages too: `node ~/.config/herdr-app/mods/live-browser/launch.js http://localhost:5173`. The same browser is on CDP at `http://127.0.0.1:9333`, so Playwright's `connectOverCDP` drives the page you are looking at.

### When to use it

The column is for **watching and lightly using** the page next to the agents working on it: seeing each change land, checking desktop and phone at once, clicking through a flow or a short form, and watching an agent drive the page. For long sessions in the page (logging in to many accounts, long forms, DevTools, video or heavy animation), use a real Chrome window beside Herdr; agents can keep driving the same browser over CDP.

### Limits

- The page is drawn from frames, not shown in a real window: a little softer than a real window, slightly behind a real one when you click, and very fast animation drops frames.
- No browser UI of its own: no DevTools, tabs, file picker, `alert` boxes, password manager or extensions.
- Switching Fit / Web / Mobile / Both reopens the page, so text typed in it is lost. Resizing or refocusing doesn't.
- One browser at a time, shared by every Herdr window.

The full list is in the [herdr-live-browser README](https://github.com/hastella/herdr-live-browser#limits).

See [RECIPE.md](RECIPE.md) for the full brief.
