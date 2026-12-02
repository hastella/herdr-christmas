# Herdr Christmas

A soft, light Christmas window: a string of glowing bulbs across the top, a
twinkling tree in a pink corner of the sidebar, and a parade along the bottom
where a bichon in a Santa hat, Rudolph and Santa hop back and forth between
piles of presents. The terminals stay plain white; the chrome is a calm
gray-blue. The sidebar lists agents by project folder as a tree, sub-agents
included, and the column on the right is a real Chromium showing the dev
server as a desktop page, a phone, or both, live.

![Herdr Christmas](preview.png)

## What you see

Left to right: a 268px sidebar, the work column, then a 560px browser column.

**Sidebar** (`chrome` #eef1f4), top to bottom:

- **Lights** (22px): a wire of 32px scallops (`wire.svg`, 14px tall) with one
  bulb at each low point. The block background is a vertical gradient from
  pink `#f9e3eb` at the top to the chrome gray `#eef1f4`.
- **Brand** (46px): the shipped `workspace-chrome` header.
- **Projects** (fills the rest, min 120px): the `project-tree` mod. Each
  project folder is a header (letter tile, name, tab count, "Needs you" when
  an agent is blocked, by itself or by any of its sub-agents) with its tabs
  under it on tree lines, each with its agent icon, title and status. Agents
  a tab started (`hc run` from inside it, so their `parent` is its terminal)
  hang under that tab one level deeper, and theirs under them.
- **Tree** (260px): pink `#f9e3eb`. The top 104px fades from `#eef1f4` into the
  pink (smoothstep, 2px strips). A 140x170 tree (`tree.svg`) sits 15px above
  the bottom edge, centered, with a glow behind its star, 13 twinkling
  ornaments, and 8 pink (`#e79ab3`) snowflakes swaying 6px side to side.
- **Footer** (69px): the shipped `workspace-chrome` footer (Settings, Add
  machine).

**Work column**, top to bottom:

- **Lights** (22px), same as the sidebar's, starting 4 bulbs later
  (`props.offset: 4`) so the colors don't line up at the seam.
- **Tabs** (42px): the shipped `tabs` mod.
- **Panes** (8px padding and gap): white cards, 10px radius, 1px `border`,
  1px `accent` when focused, a 30px `pane` header on top. A Files/Changes
  panel (368px) is on the right, hidden by default.
- **Parade** (72px): light pink `#f9e3eb`, 1px top `border`, a 9px ground
  strip `#f2a7bf` with 4px rounded top. Eight gift boxes (`gift-red`,
  `gift-gold`, `gift-green`, `gift-white`, 22 to 30px wide) at fixed shares of
  the width (left pile, middle, right pile), every other one with a gold `✦`
  fading in and out.
- **Status** (28px): the shipped `workspace-status` bar.

**Browser column** (`chrome`, 560px, 360 to 1100px), top to bottom:

- **Lights** (22px), the same wire, `props.offset: 8`.
- **Browser** (the rest, min 240px): a stack. Its `browser-launcher` child is
  the `live-browser` mod: "Browser", one line of help, a card per dev server
  that answers (URL and page title), "Back to browser" while one runs, else
  "Open browser". Opening one adds a `browser-slot` child, a terminal block
  for the browser's terminal, and shows it.
- In the browser terminal: row 1 is the bar (`☰ Local` bold, `◀ ▶`, a bold
  `⟳` with two spaces each side, the URL, then `Fit Web Mobile Both` with the
  current one in reverse video); the last row, dim, says
  `CDP http://127.0.0.1:9333` and any error. Between them, the page as an image.

**Theme** `christmas`: terminal background `#ffffff`, text `#2b3138`,
selection `#d3dbe4`, cursor and accent `#52708f`, canvas `#e6eaee`, chrome
`#eef1f4`, border `#d3dae2`, and a rose/green/gold ANSI palette.

## How it behaves

- **Bulbs:** five warm yellows. Each bulb's glass (opacity 0.5 to 1) and halo
  (0.05 to 0.3) breathe together on a period of 2600 to 4400ms, which differs
  bulb to bulb.
- **Tree:** the star glow pulses every 1.8s; ornaments twinkle from 0.25 to 1
  on periods of 1.1 to 2.3s; the snowflakes sway left and right and fade.
- **Parade:** three walkers (Rudolph 56x48, Santa 48x56, the bichon 48x48 with
  a hat layer) walk from wall to wall at 45px/s, all on one shared span
  (8px in from each edge, minus the widest sprite). They start a third of a
  round trip apart, so they pass each other head-on but never overlap
  walking the same way, even after hours or a resize. Each turns to face its
  direction (`-l0` / `-r0` sprites) and hops 3px every 440ms. There are no
  leg frames. Rudolph's nose has a red halo that glows every 1.6s.
- **Sub-agents:** click one that has a tab to show it, one without to peek.
- **Browser:** the page follows every reload of the dev server. Clicks,
  drags, the wheel and keys go to the page; Ctrl+L or a click on the URL
  edits it, Enter goes, Ctrl+R reloads. **Fit** lays the page out at the
  column's own width, scaled by the cell height (cell height / 25, 1 to 3),
  so text reads at terminal size; **Web** a 1280px desktop scaled down;
  **Mobile** 390x844 with an iPhone user agent and touch; **Both** desktop
  and phone side by side, two windows of one browser. `☰ Local` shows the
  server list while the browser keeps running behind it. Ctrl+click on a
  `localhost` / `127.0.0.1` URL in any terminal opens it here. Closing the
  browser's terminal brings the list back.
- **Projects:** a working agent shows a spinner, a blocked one a `!` and a
  "Needs you" pill on its project, done a dot, idle a ring. Click a row to
  focus that agent; click a project to fold it (remembered); hover a project
  and press `+` for a new Claude in that folder; the folder icon at the top
  adds a project from the folder picker. Spaces with the same folder merge.

## Built from

- `layouts/christmas.json`, cloned from the shipped `main` (0.1.16), root
  `"theme": "christmas"`, `"titlebar": "none"`, background `canvas`,
  terminal padding `[14, 12]`. Tree: root row → `sidebar` column
  (`xmas-lights-side`, `brand`, `projects`, `xmas-tree`, `sidebar-footer`) and
  `work` column (`xmas-lights-top`, `tabs`, `work-body` row with `main` tab
  block and the hidden `panel` stack, `xmas-parade`, `status`) and
  `browser-column` (`browser-column-top`, `browser-stack` with
  `browser-launcher`). Root `"link_handlers": ["live-browser"]`. The lights
  blocks and `tabs`/`brand` have `window_drag: true`.
- `themes/christmas.json`.
- Mods, all `"place": "none"`:
  - `xmas-lights`: `props.offset` shifts the bulb colors. No background of
    its own; the block's gradient shows through.
  - `xmas-tree`: `tree.svg` plus native `loop` animations.
  - `xmas-parade`: sprites `deer-{l,r}0.svg`, `santa-{l,r}0.svg`,
    `dog-{l,r}0.svg`, hat layers `dog-hat-{l,r}.svg`, `gift-*.svg`.
  - `project-tree`: `spaces()`, `agents()`, `home()`, `pickFolder()`,
    `setAgentOrder()`; commands `pane.focus`, `space.select`, `tab.select`,
    `tab.new`, `space.new`.
    Sub-agents come from `terminals()` (`parent`, `state`, status).
  - `live-browser`: `main.js` (the list; runs `detect.js` every 5s),
    `link.js` (`handleLink`, with a `link_handlers` pattern for local URLs
    in `mod.json`), `launch.js` (starts `browser.js` with
    `hc run --bg --name live-browser --outlive-parent` and no
    `HC_TERMINAL_ID`, so it is nobody's child; points `browser-slot` at it
    in every layout with a `browser-stack`, then `layout.select`; a running
    browser gets the URL through `open.txt` in its state folder), and
    `browser.js` (headless Chrome with `--remote-debugging-port`, CDP flat
    sessions, `Page.startScreencast` PNG frames drawn as Kitty images, SGR
    mouse and keys sent back with `Input.dispatch*`).
- Shipped mods used as-is: `workspace-chrome`, `tabs`, `pane`, `files`,
  `changes`, `workspace-status`.

## Watch out

- `div().bg()` takes a solid color only, so the tree's fade is 52 stacked 2px
  strips; a gradient belongs on the layout block's `background`.
- `.loop()` animates only opacity, width, height, left and top. Walking uses
  `.transition("left", { duration, easing: "linear" })` to the next wall,
  with `cx.timer.after` to turn around.
- Positions come from the clock (`t0` + phase), not from where the last leg
  ended. A span per sprite width makes the walkers drift together within
  minutes.
- The hat is its own static image layer over the dog. Putting it in frames
  that swap made it flicker.
- On the first size change, place the walkers and start them one frame
  (60ms) later, or the first transition doesn't show.
- Block `colors`/`background` don't recolor shipped mods that paint
  `theme().chrome` themselves; clone them if you need that.
- Herdr drops a terminal block from the layout when its terminal ends, so
  the browser terminal sits in a stack beside the list, not in its place.
- On Windows, Node's raw mode reads key records only: mouse reports never
  arrive until the console input has `ENABLE_VIRTUAL_TERMINAL_INPUT` and
  loses `QUICK_EDIT` and `MOUSE_INPUT` (`browser.js` sets them through a
  PowerShell child sharing its console).
- Node's `columns`/`rows` can keep the size the terminal started with after
  it moves into the slot. Ask `CSI 18t` (cells) and `CSI 14t` (pixels)
  every 1.5s, or clicks land in the wrong place.
- `hc run` starts programs with the core's environment, not yours: pass
  options as arguments (`--mode=both`, `--port=`, `--scale=`).
- A Chrome killed along with its terminal can stay on the port; close it
  with `Browser.close` before starting a new one. Both mode needs
  `newWindow: true`, or the tab behind stops painting.
- The pinks and grays are written as hex for this light theme; on a dark
  theme the decorations stay light.

## Done when

- Bulbs glow along the whole top of both columns, and their colors don't
  repeat at the sidebar/work seam.
- The tree area is pink, fading from the sidebar gray at its top, and the
  tree is pinned to its bottom.
- The bichon (with hat), Rudolph and Santa each walk back and forth on their
  own at the same speed, hop, turn at the walls, and never walk stacked on
  top of each other, including after resizing the window.
- Two spaces in the same folder show as one project in the sidebar.
- A planner's developer and qa show under its tab in the sidebar.
- The right column shows the dev server, follows its reloads, takes clicks,
  scrolls and keys; Both shows desktop and phone side by side; `☰ Local`
  and Ctrl+click on a localhost URL work.
- `herdr-app check` passes for each folder in `mods/`.
