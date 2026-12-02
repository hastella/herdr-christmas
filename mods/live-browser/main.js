// The browser column before a browser is running: local dev servers to open,
// or a blank browser. Opening one turns this block into the browser's terminal
// (launch.js points the layout's browser-slot at it).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, hc, appHome, theme, checking } from "herdr";

const DIR = () => `${appHome()}/mods/live-browser`;

export default class LiveBrowser extends View {
  init(_props, cx) {
    this.servers = [];
    this.live = false;
    this.busy = false;
    this.error = "";
    if (checking()) return;
    this.scan(cx);
    cx.timer.every(5000, (cx) => this.scan(cx));
  }

  scan(cx) {
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${DIR()}/detect.js`]);
      try { this.servers = JSON.parse(r.stdout || "[]"); } catch { this.servers = []; }
      const b = await hc(["get", "live-browser", "--json"]).catch(() => null);
      try { this.live = JSON.parse(b?.stdout || "{}").state === "live"; } catch { this.live = false; }
      cx.notify();
    });
  }

  open(url, cx) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("node", [`${DIR()}/launch.js`, url]);
      this.busy = false;
      if (r.code !== 0) this.error = (r.stderr || r.stdout).trim().split("\n").pop();
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const button = (id, label, sub, url) => h_flex()
      .id(id).px(10).py(8).gap(10).items_center().rounded(8)
      .border_1().border_color(t.border).bg(t.background)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.open(url, cx))
      .child(svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.accent))
      .child(v_flex().min_w(0).flex_1()
        .child(div().truncate().text_size(13).text_color(t.foreground).child(label))
        .when(Boolean(sub), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(sub))));

    return v_flex().id("live-browser").size_full().p(14).gap(8).bg(t.chrome).text_size(13)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Browser"))
        .when(this.busy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.dim).spin(900))))
      .child(div().text_size(12).text_color(t.muted)
        .child("A real Chromium in this column. Ctrl+click a localhost link in any terminal to open it here."))
      .when(this.live, (el) => el.child(button("lb-back", "Back to browser", "the page you had open", "")))
      .children(this.servers.map((s) => button(`lb-${s.url}`, s.url.replace(/^https?:\/\//, ""), s.title, s.url)))
      .when(this.servers.length === 0, (el) => el.child(div().text_size(12).text_color(t.dim).child("No dev server found on the usual ports.")))
      .when(!this.live, (el) => el.child(button("lb-blank", "Open browser", "about:blank", "about:blank")))
      .when(Boolean(this.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.error)));
  }
}
