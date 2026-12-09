// Loads the real Firefox build in Firefox and checks hiding on a local page.
// *.localhost resolves to the loopback address, so no real site is touched.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { Builder, By } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { addUbo, muted } from "./quiet.mjs";

const ext = resolve("apps/extension/dist-test/firefox");
const html = readFileSync("tests/fixtures/youtube/watch.html", "utf8");
const embed = readFileSync("tests/fixtures/youtube/embed.html", "utf8");
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.headers.host?.startsWith("news.localhost")) {
    // Another site's page with an embedded YouTube player.
    res.end(`<!doctype html><html><body><h1>News</h1><iframe id="yt" width="640" height="360" src="http://youtube.localhost:${port}/embed/sample01"></iframe></body></html>`);
  } else if (req.url?.startsWith("/embed/")) {
    res.end(embed);
  } else {
    res.end(html);
  }
}).listen(0);
const port = server.address().port;

const options = muted(new firefox.Options().addArguments("-headless"));
if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
if (process.env.GECKODRIVER) {
  builder.setFirefoxService(new firefox.ServiceBuilder(process.env.GECKODRIVER));
}
const driver = await builder.build();
await addUbo(driver);

let failed = false;
const check = (name, ok) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed = true;
};

try {
  const addonId = await driver.installAddon(ext, true);
  check("temporary add-on installs", Boolean(addonId));
  await driver.sleep(1500);
  await driver.get(`http://youtube.localhost:${port}/watch?v=dQw4w9WgXcQ`);
  await driver.sleep(1500);
  const state = await driver.executeScript(`
    const hidden = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length === 0; };
    return {
      route: document.documentElement.getAttribute("data-algone-route"),
      show: document.documentElement.getAttribute("data-algone-show"),
      sidebar: hidden("ytd-watch-next-secondary-results-renderer"),
      comments: hidden("ytd-comments#comments"),
    };
  `);
  console.log(state);
  check("content script ran and wrote attributes", state.show !== null);
  check("route attribute is set", state.route === "watch");
  check("sidebar recommendations hidden", state.sidebar === true);
  check("comments stay visible", state.comments === false);
  // The panel iframe proves extension pages load inside a page under Firefox.
  const frames = await driver.findElements(By.css('iframe[data-algone-panel="save"]'));
  check("save panel iframe mounted", frames.length === 1);

  // A YouTube player embedded in another site: Algone runs in that frame only.
  await driver.get(`http://news.localhost:${port}/`);
  await driver.sleep(1500);
  check("Algone leaves the other site's page alone", (await driver.executeScript(
    `return document.documentElement.hasAttribute("data-algone-show")`,
  )) === false);
  await driver.switchTo().frame(await driver.findElement(By.css("iframe#yt")));
  const framed = await driver.executeScript(`
    const shown = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; };
    return {
      ran: document.documentElement.hasAttribute("data-algone-show"),
      route: document.documentElement.getAttribute("data-algone-route"),
      more: shown("#more-videos"), recs: shown("#recs"), pause: shown("#pause-overlay"),
      video: shown("video.html5-main-video"), title: shown("#title"),
      panels: document.querySelectorAll("iframe[data-algone-panel]").length,
    };
  `);
  await driver.switchTo().defaultContent();
  console.log(framed);
  check("content script ran in the embedded player", framed.ran === true && framed.route === "embed");
  check("embedded player's suggestions hidden", !framed.more && !framed.recs && !framed.pause);
  check("embedded player's video and title stay", framed.video && framed.title);
  check("no Algone panels inside the embedded player", framed.panels === 0);
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await driver.quit();
  server.close();
}
void execFileSync;
void join;
process.exit(failed ? 1 : 0);
