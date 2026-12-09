// PC modes end to end on copies of the installed mode profiles, real sites, real Developer Edition.
//
//   node tests/e2e-modes/switch.mjs [--profiles draw,fun] [--keep]
//
// For each profile copy: install.py runs against it (temp personal.json, temp mode file, test host),
// Developer Edition starts headless on it, nine tabs open, and the temp mode file goes
// draw -> money -> fun -> money. After every switch each tab must show what that mode allows
// within 35 s. Then: Algone survives a restart (installed, enabled, unsigned), a private window is
// blocked the same way, and with the host unregistered the profile's own fallback mode applies.
//
// Never touches the real profiles, the real mode file or the real host. Prints paths only, never
// full addresses, titles or anything from the signed-in pages. Results: local-snapshots/e2e-modes/.
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  addonEntry, copyProfile, pacFor, pathOf, EXT_ID, isBlockedUrl, killOwn, launch, outcome, realSetup, regDelete, regHas, removeDir,
  results, runInstaller, SWITCH_LIMIT_MS, UBO_ID, until, workspace,
} from "./lib.mjs";

const { values: args } = parseArgs({ options: { profiles: { type: "string", default: "draw,fun" }, keep: { type: "boolean" } } });
const modes = args.profiles.split(",").filter(Boolean);
const R = results("switch");

// What each mode does to each tab. "allow" means the page loads on its own host.
export const TABS = [
  { id: "twitch", url: "https://www.twitch.tv/", host: "twitch.tv", draw: "block", money: "block", fun: "allow" },
  { id: "reddit-front", url: "https://www.reddit.com/", host: "reddit.com", draw: "block", money: "block", fun: "allow" },
  { id: "reddit-thread", url: "https://www.reddit.com/r/IAmA/comments/z1c9z/i_am_barack_obama_president_of_the_united_states/", host: "reddit.com", draw: "block", money: "allow", fun: "allow" },
  { id: "youtube-home", url: "https://www.youtube.com/", host: "youtube.com", draw: "block", money: "allow", fun: "allow" },
  { id: "youtube-watch", url: "https://www.youtube.com/watch?v=jNQXAC9IVRw", host: "youtube.com", draw: "block", money: "allow", fun: "allow" },
  // In Fun, Algone turns a Short into the normal watch page; Money allows that page.
  { id: "youtube-short", url: "https://www.youtube.com/shorts/ixuNjxjSfmM", host: "youtube.com", draw: "block", money: "block", fun: "allow", becomes: "/watch" },
  { id: "discord", url: "https://discord.com/channels/@me", host: "discord.com", draw: "allow", money: "allow", fun: "allow" },
  { id: "github", url: "https://github.com/mozilla/gecko-dev", host: "github.com", draw: "block", money: "allow", fun: "allow" },
  { id: "drawing-ref", url: "https://line-of-action.com/", host: "line-of-action.com", draw: "allow", money: "allow", fun: "allow" },
];
const SEQUENCE = ["draw", "money", "fun", "money"];

const setup = realSetup();
const ws = workspace("e2e");
const copies = {};
const drivers = new Set();
const summary = {};
const pacs = {};

async function stop(driver) {
  drivers.delete(driver);
  await driver.quit().catch(() => undefined);
}

/** Per tab handle: waits until each shows what `mode` expects; reopens tabs that are allowed again. */
async function settle(driver, handles, mode, label) {
  const row = {};
  const t0 = Date.now();
  // Blocks must arrive by themselves within 35 s (the background re-checks open tabs).
  const pending = new Set(TABS.filter((t) => t[mode] === "block").map((t) => t.id));
  while (pending.size && Date.now() - t0 < SWITCH_LIMIT_MS + 5_000) {
    for (const id of [...pending]) {
      await driver.switchTo().window(handles[id]);
      const at = await driver.getCurrentUrl();
      const tab = TABS.find((t) => t.id === id);
      if (isBlockedUrl(at) || (tab.becomes && mode !== "draw" && new URL(at).pathname === tab.becomes)) pending.delete(id);
    }
    if (pending.size) await driver.sleep(1000);
  }
  const blockMs = Date.now() - t0;
  for (const tab of TABS) {
    await driver.switchTo().window(handles[tab.id]);
    // Where Algone allows a page, the profile's own PAC filter may still refuse it (network error).
    const want = tab[mode] === "block" ? "blocked" : pacs[label](tab.url) ? "neterror" : "allowed";
    let got = await outcome(driver, tab.host);
    if (tab.becomes && got === "allowed" && (await pathOf(driver)) === tab.becomes) {
      got = mode === "draw" ? got : tab[mode] === "block" ? "blocked" : got;
      R.note(`${label}: ${mode}: ${tab.id} shows ${tab.becomes} (Algone turned the Short into a watch page)`);
    }
    if (want !== "blocked" && got === "blocked") {
      // The blocked page says "This page is allowed now" once Algone hears of the new mode (up to
      // 30 s); open the page as its button would, again every few seconds until it loads.
      while (got === "blocked" && Date.now() - t0 < SWITCH_LIMIT_MS + 5_000) {
        await driver.get(tab.url).catch(() => undefined);
        got = await until(driver, async () => ((await outcome(driver, tab.host)) === want ? want : false), 4_000) || (await outcome(driver, tab.host));
      }
      R.check(`${label}: ${mode}: ${tab.id} opens again within 35 s of the switch`, got === want && Date.now() - t0 <= SWITCH_LIMIT_MS + 4_000, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
    row[tab.id] = got;
    R.check(`${label}: ${mode}: ${tab.id} ${want}`, got === want, got === want ? "" : got);
  }
  R.check(`${label}: ${mode}: every refused tab blocked within 35 s`, pending.size === 0 && blockMs <= SWITCH_LIMIT_MS, `${(blockMs / 1000).toFixed(1)} s`);
  return row;
}

try {
  if (regHas(`${"HKCU\\Software\\Mozilla\\NativeMessagingHosts"}\\${setup.realHost}`)) R.note("real host is registered and left alone");
  for (const m of modes) {
    copies[m] = copyProfile(setup.profiles[m], join(ws.dir, `${m}-profile`));
  }
  ws.setMode("draw");
  const inst = runInstaller(ws, copies);
  R.check("install.py on the copies exits 0", inst.code === 0, `exit ${inst.code}`);
  if (inst.code !== 0) console.log(inst.out.split("\n").slice(-6).join("\n").replaceAll(process.env.USERPROFILE ?? "\u0000", "~"));
  const again = runInstaller(ws, copies, { skipBuild: true });
  R.check("install.py again changes nothing and exits 0", again.code === 0 && !/wrote |registered |copied /.test(again.out), `exit ${again.code}`);

  for (const m of modes) {
    const profile = copies[m];
    const label = `${m}-profile`;
    summary[label] = {};
    pacs[label] = pacFor(profile);
    if (pacs[label]("https://www.twitch.tv/")) R.note(`${label}: the profile's PAC proxy filter also refuses some sites; those pages count as network errors where Algone allows them`);
    let driver = await launch(profile, { work: ws.dir });
    drivers.add(driver);
    R.check(`${label}: uBlock Origin runs`, ["profile", "temporary"].includes(driver.uboVia), driver.uboVia);
    const entry = addonEntry(profile, EXT_ID);
    R.check(`${label}: Algone installed and active`, entry?.active && !entry.userDisabled, entry ? `active=${entry.active}` : "missing");

    // Open every tab while the mode is draw.
    ws.setMode("draw");
    await driver.sleep(1000);
    const handles = {};
    let first = true;
    for (const tab of TABS) {
      if (!first) await driver.switchTo().newWindow("tab");
      first = false;
      handles[tab.id] = await driver.getWindowHandle();
      await driver.get(tab.url).catch(() => undefined);
    }
    for (const [i, mode] of SEQUENCE.entries()) {
      if (i > 0) ws.setMode(mode, mode === "money" ? { task: "Test task" } : {});
      summary[label][`${i + 1}-${mode}`] = await settle(driver, handles, mode, label);
    }

    // Restart: Algone must come back installed, enabled and unsigned, and keep blocking.
    await stop(driver);
    driver = await launch(profile, { work: ws.dir });
    drivers.add(driver);
    const after = addonEntry(profile, EXT_ID);
    R.check(`${label}: after restart Algone is installed and enabled`, after?.active && !after.userDisabled && !after.appDisabled, after ? `active=${after.active}` : "missing");
    R.check(`${label}: after restart Algone is unsigned (signedState -1 or none)`, after && (after.signedState === -1 || after.signedState === undefined || after.signedState === null), String(after?.signedState));
    await driver.get("https://www.twitch.tv/").catch(() => undefined);
    R.check(`${label}: after restart Money still blocks Twitch`, await until(driver, async () => (await outcome(driver, "twitch.tv")) === "blocked", 10_000));
    await stop(driver);

    // Private window: the same blocks.
    driver = await launch(profile, { work: ws.dir, private: true });
    drivers.add(driver);
    await driver.get("https://www.twitch.tv/").catch(() => undefined);
    R.check(`${label}: private window: Money blocks Twitch`, await until(driver, async () => (await outcome(driver, "twitch.tv")) === "blocked", 10_000));
    await driver.get(TABS[2].url).catch(() => undefined);
    R.check(`${label}: private window: Money lets a Reddit thread load`, await until(driver, async () => (await outcome(driver, "reddit.com")) === "allowed", 15_000));
    await driver.get("https://www.reddit.com/r/popular/").catch(() => undefined);
    R.check(`${label}: private window: Money blocks /r/popular`, await until(driver, async () => (await outcome(driver, "reddit.com")) === "blocked", 10_000));
    await stop(driver);
    killOwn(profile);
  }

  // Host unregistered: each profile falls back to its own mode, whatever the mode file says.
  regDelete(ws.hostKey);
  R.check("test host unregistered", !regHas(ws.hostKey));
  for (const m of modes) {
    const profile = copies[m];
    const label = `${m}-profile`;
    // A file that disagrees with the profile, so a host answer would show.
    ws.setMode(m === "fun" ? "money" : "fun");
    const driver = await launch(profile, { work: ws.dir });
    drivers.add(driver);
    await driver.sleep(3000);
    await driver.get("https://www.twitch.tv/").catch(() => undefined);
    const want = m === "fun" ? "allowed" : "blocked";
    const got = await until(driver, async () => ((await outcome(driver, "twitch.tv")) === want ? want : false), 12_000) || (await outcome(driver, "twitch.tv"));
    R.check(`${label}: no host: the profile's ${m} fallback decides Twitch (${want})`, got === want, got);
    if (m === "draw") {
      await driver.get("https://line-of-action.com/").catch(() => undefined);
      R.check(`${label}: no host: drawing reference still loads`, await until(driver, async () => (await outcome(driver, "line-of-action.com")) === "allowed", 15_000));
    }
    await stop(driver);
    killOwn(profile);
  }
} catch (e) {
  R.check("run finished without an error", false, String(e?.message ?? e).split("\n")[0].replaceAll(process.env.USERPROFILE ?? "\u0000", "~").slice(0, 200));
} finally {
  for (const d of drivers) await d.quit().catch(() => undefined);
  for (const p of Object.values(copies)) killOwn(p);
  regDelete(ws.hostKey);
  R.check("test host key removed", !regHas(ws.hostKey));
  R.save({ summary });
  if (!args.keep) R.check("profile copies deleted", await removeDir(ws.dir));
}
console.log(JSON.stringify(summary, null, 1));
process.exit(R.failed() ? 1 : 0);
