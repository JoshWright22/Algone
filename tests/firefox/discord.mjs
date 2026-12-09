// Discord in real Firefox.
//
//   node tests/firefox/discord.mjs
//     Offline. Serves the hand-built Discord fixtures from a local server, applies the built
//     css/discord.css the way the extension does, and checks hiding in Gecko.
//
//   node tests/firefox/discord.mjs --profile <dir>
//     Live, signed in. <dir> is a Firefox profile YOU signed in to Discord with (a copy, never
//     your everyday profile). Loads the Firefox build as a temporary add-on, then: checks the
//     Friends page, opens your first DM by its link, types into the composer WITHOUT sending and
//     clears it, opens your first server and switches channel, and checks Discover and Shop.
//     It never sends, reacts, joins, leaves or changes settings. Output holds no names, ids
//     or message text, only pass/fail lines.
//
// FIREFOX_BIN picks the browser (default: Firefox Developer Edition on Windows, else firefox).
// Build first: node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Builder, By, Key } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { addUbo, muted } from "./quiet.mjs";

const { values: args } = parseArgs({ options: { profile: { type: "string" }, wait: { type: "string", default: "10000" } } });
const dist = resolve("apps/extension/dist-test/firefox");
if (!existsSync(join(dist, "css/discord.css"))) {
  console.error("Build first: node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test");
  process.exit(2);
}
const rule = JSON.parse(readFileSync("packages/rules/sites/discord.json", "utf8"));
const devEdition = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Firefox Developer Edition", "firefox.exe");
const bin = process.env.FIREFOX_BIN ?? (devEdition && existsSync(devEdition) ? devEdition : undefined);

const options = muted(new firefox.Options().addArguments("-headless").windowSize({ width: 1400, height: 900 }));
if (args.profile) options.addArguments("-profile", resolve(args.profile));
if (bin) options.setBinary(bin);
const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
if (process.env.GECKODRIVER) builder.setFirefoxService(new firefox.ServiceBuilder(process.env.GECKODRIVER));
const driver = await builder.build();
await addUbo(driver);

let failed = false;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed = true;
};
/** missing | hidden | visible, for the first element matching each selector. Reads no text. */
const states = (selectors) => driver.executeScript(`
  return arguments[0].map((s) => {
    let els = [];
    try { els = [...document.querySelectorAll(s)]; } catch { return "bad selector"; }
    if (!els.length) return "missing";
    return els.some((e) => e.getClientRects().length > 0 && e.getBoundingClientRect().right > 0) ? "visible" : "hidden";
  });
`, selectors);
const state = async (selector) => (await states([selector]))[0];
const elementState = async (id) => {
  const all = await states(rule.elements.find((e) => e.id === id).selectors);
  if (all.includes("visible")) return "visible";
  return all.includes("hidden") ? "hidden" : "missing";
};
const settle = (ms = Number(args.wait)) => driver.sleep(ms);

async function fixtures() {
  const css = readFileSync(join(dist, "css/discord.css"), "utf8");
  const routes = { "/discovery/servers": "discovery", "/shop": "store" };
  const files = { "/channels/@me": "friends", "/channels/@me/1": "dm", "/channels/2/3": "server", "/discovery/servers": "discovery", "/shop": "shop" };
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    const name = files[path];
    if (!name) return res.writeHead(404).end();
    const html = readFileSync(`tests/fixtures/discord/${name}.html`, "utf8")
      .replace("<html", `<html data-algone-show="" data-algone-hide="" data-algone-off="" data-algone-route="${routes[path] ?? ""}"`)
      .replace("</head>", `<style>${css}</style></head>`);
    res.setHeader("content-type", "text/html");
    res.end(html);
  }).listen(0);
  const base = `http://localhost:${server.address().port}`;
  try {
    const servers = '[data-list-id="guildsnav"] [role="group"][aria-label="Servers"]';
    await driver.get(`${base}/channels/@me`);
    for (const id of ["serverUnreads", "serverBadges", "discover", "nitroShopQuests", "activeNow"]) {
      check(`friends: ${id} hidden`, (await elementState(id)) === "hidden");
    }
    for (const p of rule.protected.filter((p) => p.label !== "Message composer (in a DM or channel)" && !p.label.includes("search (in") && !p.label.includes("Channel list"))) {
      check(`friends: ${p.label} visible`, (await state(p.selector)) === "visible");
    }
    check("friends: DM unread badge in the server bar visible", (await state("#dm-badge")) === "visible");
    check("friends: page visible", (await state('div[class*="page_"]')) === "visible");
    check(`friends: every server icon visible`, (await driver.findElements(By.css(`${servers} [role="treeitem"]`))).length === 4 &&
      (await states([`${servers} [role="treeitem"]`]))[0] === "visible");

    await driver.get(`${base}/channels/@me/1`);
    const box = await driver.findElement(By.css('form [role="textbox"][data-slate-editor="true"]'));
    await box.click();
    await box.sendKeys("hello");
    check("dm: composer takes typing", (await box.getText()).includes("hello"));
    check("dm: search visible", (await state('[class*="searchBar_"] [role="combobox"]')) === "visible");
    check("dm: call buttons visible", (await state('[aria-label="Start Voice Call"]')) === "visible");
    check("dm: gift upsell hidden", (await state('form [aria-label="Send a gift"]')) === "hidden");

    await driver.get(`${base}/channels/2/3`);
    check("server: channel links visible", (await state('ul[aria-label="Channels"] a[href^="/channels/"]')) === "visible");
    check("server: boost row hidden", (await state("#boost-row")) === "hidden");
    check("server: channel unread marks visible by default", (await elementState("channelUnreads")) === "visible");
    check("server: selected server marker visible", (await state(`${servers} [class*="selected__"]`)) === "visible");

    await driver.get(`${base}/discovery/servers`);
    check("discovery: page hidden", (await elementState("discoverPages")) === "hidden");
    check("discovery: server bar visible", (await state('[data-list-item-id="guildsnav___home"]')) === "visible");
    await driver.get(`${base}/shop`);
    check("shop: page hidden", (await elementState("storePages")) === "hidden");
    check("shop: DM list visible", (await state('nav[class*="privateChannels_"] a[href^="/channels/@me/"]')) === "visible");
  } finally {
    server.close();
  }
}

async function live() {
  await driver.installAddon(dist, true);
  await settle(1500);
  await driver.get("https://discord.com/channels/@me");
  await settle();
  const walls = await states(rule.walls);
  if (walls.some((s) => s !== "missing")) {
    console.log("inconclusive: Discord served a login page, so this profile is not signed in");
    process.exitCode = 3;
    return;
  }
  check("Algone ran", await driver.executeScript(`return document.documentElement.hasAttribute("data-algone-show")`));
  for (const id of rule.probes[0].expect) check(`friends: ${id} hidden`, (await elementState(id)) === "hidden", await elementState(id));
  check("friends: server badges not visible", (await elementState("serverBadges")) !== "visible");
  for (const label of ["Direct Messages button", "Direct message list", "Find or start a conversation", "Server icons", "Friends list", "User settings"]) {
    const p = rule.protected.find((x) => x.label === label);
    check(`friends: ${label} visible`, (await state(p.selector)) === "visible");
  }

  // A DM opened by its direct link, the way a link from elsewhere would.
  const dmHref = await driver.executeScript(`return document.querySelector('nav[class*="privateChannels_"] a[href^="/channels/@me/"]')?.getAttribute("href") ?? null`);
  if (dmHref) {
    await driver.get(`https://discord.com${dmHref}`);
    await settle(8000);
    const sel = 'form [role="textbox"][data-slate-editor="true"]';
    check("dm link: composer visible", (await state(sel)) === "visible");
    const box = await driver.findElement(By.css(sel));
    await box.click();
    await box.sendKeys("algone check, not sent");
    const typed = await driver.executeScript(`return document.querySelector(arguments[0]).textContent.includes("algone check, not sent")`, sel);
    // Clear it again (the editor applies keys asynchronously, so retry). Enter is never pressed.
    let cleared = false;
    for (let i = 0; i < 5 && !cleared; i++) {
      await box.sendKeys(Key.CONTROL, "a");
      await box.sendKeys(Key.BACK_SPACE);
      await driver.sleep(600);
      cleared = await driver.executeScript(`return document.querySelector(arguments[0]).textContent.replace(/[\\u200b\\ufeff]/g, "").trim() === ""`, sel);
    }
    check("dm link: composer takes typing and clears (nothing sent)", typed && cleared, `typed ${typed}, cleared ${cleared}`);
    check("dm link: message search visible", (await state('[class*="searchBar_"] [role="combobox"]')) === "visible");
    check("dm link: gift upsell hidden", (await state('form [aria-label="Send a gift"]')) !== "visible");
  } else {
    console.log("skip: no DM in the list");
  }

  const server = await driver.findElements(By.css('[data-list-id="guildsnav"] [role="group"][aria-label="Servers"] > [class*="listItem_"] [role="treeitem"]'));
  if (server.length) {
    await server[0].click();
    await settle(6000);
    check("server: channel list visible", (await state('ul[aria-label="Channels"] a[href^="/channels/"]')) === "visible");
    check("server: composer visible", (await state('form [role="textbox"][data-slate-editor="true"]')) === "visible");
    check("server: search visible", (await state('[class*="searchBar_"] [role="combobox"]')) === "visible");
    check("server: boost upsell not visible", (await elementState("upsells")) !== "visible");
    const other = await driver.findElements(By.css('ul[aria-label="Channels"] li[class*="containerDefault_"]:not([class*="selected_"]) a[href^="/channels/"]'));
    if (other.length) {
      await other[0].click();
      await settle(3000);
      check("server: switching channel keeps the composer", (await state('form [role="textbox"][data-slate-editor="true"]')) === "visible");
    }
  } else {
    console.log("skip: no top-level server in the list");
  }

  for (const [path, id] of [["/discovery/servers", "discoverPages"], ["/shop", "storePages"]]) {
    await driver.get(`https://discord.com${path}`);
    await settle();
    check(`${path}: page hidden`, (await elementState(id)) === "hidden");
    check(`${path}: server bar visible`, (await state('[data-list-item-id="guildsnav___home"]')) === "visible");
  }
  // Back to Friends in-app (Shop sits under the DM home, so use the Friends link): the page must show again.
  await driver.findElement(By.css('nav[class*="privateChannels_"] a[href="/channels/@me"]')).click();
  await settle(4000);
  const where = await driver.executeScript(`return location.pathname.replace(/\d+/g, "n") + " route=" + document.documentElement.getAttribute("data-algone-route")`);
  check("home again: page visible", (await state('div[class*="page_"]')) === "visible", where);
}

try {
  await (args.profile ? live() : fixtures());
} catch (e) {
  console.error(String(e).split("\n")[0].slice(0, 200));
  failed = true;
} finally {
  await driver.quit();
}
if (failed) process.exitCode = 1;
