// Ctrl+click (Cmd+click on macOS) a local dev-server URL in any terminal:
// it opens in the live browser column instead of the system browser.
import { exec, appHome } from "herdr";

export async function handleLink(click) {
  if (click.link.kind !== "url") return "pass";
  const r = await exec("node", [`${appHome()}/mods/live-browser/launch.js`, click.link.url]);
  return r.code === 0 ? "handled" : "pass";
}
