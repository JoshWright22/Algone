// The personal build in Firefox Developer Edition, with a test native host.
// Proves: the mode comes from the host; switching the mode file from fun to money blocks an open
// Twitch tab within 35 seconds; the Reddit front page is refused while a thread loads.
// Local pages (served through an http proxy, so the real host names are kept) make it repeatable;
// one pass on the real sites follows unless ALGONE_SKIP_REAL=1.
//
// Windows only (the host is registered under HKCU). Everything it makes is removed at the end.
// Browser: FIREFOX_BIN, else "firefox" in %LOCALAPPDATA%\Algone\personal.json, else Developer Edition
// under %LOCALAPPDATA%. Release Firefox cannot load an unsigned personal build, so do not point it there.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Builder } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { addUbo, muted } from "./quiet.mjs";

const KEY_ROOT = "HKCU\\Software\\Mozilla\\NativeMessagingHosts";
const EXT_ID = "algone@joshwright22.github.io";
const SWITCH_LIMIT_MS = 35_000;

function firefoxBinary() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const local = process.env.LOCALAPPDATA ?? "";
  try {
    const cfg = JSON.parse(readFileSync(join(local, "Algone", "personal.json"), "utf8"));
    if (cfg.firefox && existsSync(cfg.firefox)) return cfg.firefox;
  } catch {
    // No personal.json: use the usual place.
  }
  return join(local, "Firefox Developer Edition", "firefox.exe");
}

const regHas = (key) => {
  try {
    execFileSync("reg", ["query", key], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

// Another run (or another tool's test) may own the usual name; never touch theirs.
let hostName = process.env.ALGONE_TEST_HOST ?? "algone_mode_test";
if (regHas(`${KEY_ROOT}\\${hostName}`)) hostName = `${hostName}_${process.pid}`;
const hostKey = `${KEY_ROOT}\\${hostName}`;

const work = mkdtempSync(join(tmpdir(), "algone-ffpc-"));
const modeFile = join(work, "mode.json");
const setMode = (mode, extra = {}) =>
  writeFileSync(modeFile, JSON.stringify({ mode, since: new Date().toISOString(), ...extra }));

let failed = false;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed = true;
};

// ---- The test host: answers {"t":"getMode"} from the temp mode file, as the real host does.
const stub = join(work, "host.mjs");
writeFileSync(stub, `
import { readFileSync } from "node:fs";
const MODE_FILE = ${JSON.stringify(modeFile)};
let buf = Buffer.alloc(0);
process.stdin.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length < 4) return;
  const len = buf.readUInt32LE(0);
  if (buf.length < 4 + len) return;
  let reply;
  try {
    reply = JSON.parse(readFileSync(MODE_FILE, "utf8"));
  } catch (e) {
    reply = { mode: "fun", since: "", error: String(e) };
  }
  const body = Buffer.from(JSON.stringify(reply));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
});
`);
const bat = join(work, "host.bat");
writeFileSync(bat, `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`);
const manifestPath = join(work, `${hostName}.json`);
writeFileSync(manifestPath, JSON.stringify({
  name: hostName,
  description: "Algone test host",
  path: bat,
  type: "stdio",
  allowed_extensions: [EXT_ID],
}, null, 2));

// ---- Local pages, by host name. Firefox sends http requests to this server as a proxy.
const THREAD = "/r/programming/comments/abc123/a_question/";
const fixture = (name) => readFileSync(join("tests/fixtures", `${name}.html`), "utf8");
let frameHits = 0;
const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  };
  if (url.hostname === "www.twitch.tv") return send(200, fixture("twitch/home"));
  if (url.hostname === "youtube.localhost") return send(200, fixture("youtube/watch"));
  if (url.hostname === "player.twitch.tv") {
    frameHits++;
    return send(200, "<!doctype html><p>player</p>");
  }
  if (url.hostname === "www.reddit.com" && url.pathname.includes("/comments/")) {
    const frame = url.searchParams.has("frame") ? `<iframe src="http://player.twitch.tv/?channel=x"></iframe>` : "";
    return send(200, `<!doctype html><title>Thread</title><h1 id="thread">A thread</h1>${frame}`);
  }
  if (url.hostname === "www.reddit.com") return send(200, fixture("reddit/popular"));
  return send(404, "");
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = server.address().port;

const ext = join(work, "build");
let driver;
try {
  execFileSync(process.execPath, [
    "apps/extension/scripts/build.mjs", "--target", "firefox", "--test", "--personal",
    "--profile-mode", "fun", "--native-host-name", hostName, "--out-dir", ext,
  ], { stdio: "inherit" });
  setMode("fun");
  execFileSync("reg", ["add", hostKey, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], { stdio: "ignore" });

  const binary = firefoxBinary();
  check("Firefox Developer Edition found", existsSync(binary));
  const options = muted(new firefox.Options().addArguments("-headless").setBinary(binary));
  for (const [k, v] of Object.entries({
    "network.proxy.type": 1,
    "network.proxy.http": "127.0.0.1",
    "network.proxy.http_port": port,
    "network.proxy.no_proxies_on": "",
    "network.proxy.allow_hijacking_localhost": true,
    // Keep the local pages on http.
    "dom.security.https_first": false,
    "dom.security.https_first_pbm": false,
    "dom.security.https_only_mode": false,
    "network.stricttransportsecurity.preloadlist": false,
    "browser.fixup.fallback-to-https": false,
    // Put the background to sleep after 5 s idle (the default is 30 s), so the test proves the
    // alarm wakes it to notice a mode switch, not just a timer in a background that stayed awake.
    "extensions.background.idle.timeout": 5000,
  })) options.setPreference(k, v);
  const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
  if (process.env.GECKODRIVER) builder.setFirefoxService(new firefox.ServiceBuilder(process.env.GECKODRIVER));
  driver = await builder.build();
  await addUbo(driver);

  const id = await driver.installAddon(resolve(ext, "firefox"), true);
  check("personal build installs as a temporary add-on", id === EXT_ID, id);
  await driver.sleep(2000);

  const blocked = async () => /\/blocked\.html\?url=/.test(await driver.getCurrentUrl());
  const text = (sel) => driver.executeScript(`return document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  // Extension pages cannot be scripted from WebDriver in Firefox, so the mode is read from a
  // supported page, where test builds write it to an attribute.
  const pcSeen = async () => {
    await driver.get("http://youtube.localhost/watch?v=abc");
    for (let i = 0; i < 20; i++) {
      const v = await driver.executeScript(`return document.documentElement.getAttribute("data-algone-pc")`);
      if (v) return v;
      await driver.sleep(100);
    }
    return null;
  };

  const first = await pcSeen();
  check("Fun mode comes from the native host", first === "fun:host", first);

  // Fun: Twitch loads.
  await driver.get("http://www.twitch.tv/");
  await driver.sleep(1000);
  check("Fun mode: Twitch loads", !(await blocked()) && (await driver.getCurrentUrl()).startsWith("http://www.twitch.tv/"));

  // Switch the PC to Money with the Twitch tab open; it must be blocked within 35 seconds.
  setMode("money", { task: "Test task" });
  const t0 = Date.now();
  while (Date.now() - t0 < SWITCH_LIMIT_MS + 5_000 && !(await blocked())) await driver.sleep(250);
  const took = Date.now() - t0;
  check("switching fun -> money blocks the open Twitch tab within 35 s", (await blocked()) && took <= SWITCH_LIMIT_MS, `${(took / 1000).toFixed(1)} s`);
  check("the blocked address carries the refused page", decodeURIComponent(await driver.getCurrentUrl()).endsWith("url=http://www.twitch.tv/"));
  check("Money mode comes from the native host", (await pcSeen()) === "money:host");

  // Money: the Reddit front page is refused before it loads; a thread loads.
  await driver.get("http://www.reddit.com/");
  await driver.sleep(800);
  check("Money mode: Reddit front page goes to the blocked page", await blocked());
  await driver.get(`http://www.reddit.com${THREAD}`);
  await driver.sleep(800);
  check("Money mode: a Reddit thread loads", !(await blocked()) && (await text("#thread")) === "A thread");

  // In-page route change from the thread to the front page.
  await driver.executeScript(`history.pushState({}, "", "/r/popular/")`);
  const t1 = Date.now();
  while (Date.now() - t1 < 5_000 && !(await blocked())) await driver.sleep(100);
  check("Money mode: an in-page move to /r/popular/ is blocked", await blocked());
  // The blocked page took the refused entry's place, so Back returns to the thread.
  await driver.navigate().back();
  await driver.sleep(1000);
  check("Back from the blocked page returns to the thread", (await driver.getCurrentUrl()) === `http://www.reddit.com${THREAD}`, await driver.getCurrentUrl());

  // A Twitch player inside an allowed page never loads in Money mode.
  frameHits = 0;
  await driver.get(`http://www.reddit.com${THREAD}?frame=1`);
  await driver.sleep(1500);
  check("Money mode: a Twitch player frame inside an allowed page is stopped", !(await blocked()) && frameHits === 0, `${frameHits} loads`);

  // Back to Fun: Twitch loads again.
  setMode("fun");
  const t2 = Date.now();
  let ok = false;
  while (Date.now() - t2 < SWITCH_LIMIT_MS + 5_000 && !ok) {
    await driver.get("http://www.twitch.tv/");
    await driver.sleep(500);
    ok = !(await blocked());
    if (!ok) await driver.sleep(2_000);
  }
  check("switching back to fun lets Twitch load", ok, `${((Date.now() - t2) / 1000).toFixed(1)} s`);
  // Control for the frame check: in Fun the same player frame does load.
  frameHits = 0;
  await driver.get(`http://www.reddit.com${THREAD}?frame=1`);
  await driver.sleep(1500);
  check("Fun mode: the same Twitch player frame loads", frameHits > 0, `${frameHits} loads`);

  if (process.env.ALGONE_SKIP_REAL !== "1") {
    // The real sites, over https, logged out. Blocked pages never reach the network.
    setMode("money");
    await driver.sleep(SWITCH_LIMIT_MS);
    await driver.get("https://www.twitch.tv/");
    await driver.sleep(1500);
    check("real: https://www.twitch.tv/ is blocked in Money mode", await blocked());
    await driver.get("https://www.reddit.com/");
    await driver.sleep(1500);
    check("real: https://www.reddit.com/ is blocked in Money mode", await blocked());
    await driver.get("https://www.reddit.com/search/?q=firefox");
    await driver.sleep(4000);
    const at = await driver.getCurrentUrl();
    // Only the path is printed: real addresses can carry the site's own tokens.
    check("real: Reddit search loads in Money mode", !(await blocked()) && at.startsWith("https://www.reddit.com/"), new URL(at).pathname);
    await driver.get("https://www.youtube.com/results?search_query=firefox");
    await driver.sleep(4000);
    check("real: YouTube search loads in Money mode", !(await blocked()));
    // The page's own route change, seen by the content script (the guard), not a new load.
    await driver.executeScript(`history.pushState({}, "", "/feed/trending")`);
    const t3 = Date.now();
    while (Date.now() - t3 < 5_000 && !(await blocked())) await driver.sleep(100);
    check("real: an in-page move to YouTube Trending is blocked", await blocked(), `${Date.now() - t3} ms`);
    await driver.get("https://www.youtube.com/feed/trending");
    await driver.sleep(1500);
    check("real: YouTube Trending is blocked in Money mode", await blocked());
  }
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await driver?.quit().catch(() => undefined);
  server.close();
  try {
    execFileSync("reg", ["delete", hostKey, "/f"], { stdio: "ignore" });
  } catch {
    // Never added.
  }
  rmSync(work, { recursive: true, force: true });
  check("test host key removed", !regHas(hostKey));
}
process.exit(failed ? 1 : 0);
