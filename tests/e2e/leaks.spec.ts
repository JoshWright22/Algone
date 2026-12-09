// Leaks that need extension code, not just a selector: players embedded in other pages, clip
// feeds that move on by themselves, and raids or hosts that carry you to another channel.
import type { Frame, Page, Route } from "@playwright/test";
import { expect, fixture, getStorage, setStorage, test, waitAttrs, type Harness } from "./harness";

const html = (body: string) => (route: Route) =>
  route.request().resourceType() === "document"
    ? route.fulfill({ status: 200, contentType: "text/html", body })
    : route.fulfill({ status: 204, body: "" });

/** Starts the frame's video on a real click, from a canvas stream, so no network is needed. */
async function playInFrame(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const g = c.getContext("2d")!;
    setInterval(() => {
      g.fillStyle = `hsl(${Date.now() % 360} 50% 50%)`;
      g.fillRect(0, 0, 64, 36);
    }, 50);
    const v = document.querySelector("video")!;
    v.muted = true;
    v.srcObject = c.captureStream(10);
    document.querySelector("#play")!.addEventListener("click", () => void v.play());
  });
  await frame.click("#play");
}

const shownIn = (frame: Frame | Page, selector: string) =>
  frame.evaluate((s) => {
    const e = document.querySelector(s);
    if (!e || e.getClientRects().length === 0) return false;
    for (let n: Element | null = e; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return false;
    return true;
  }, selector);

test("YouTube players embedded in another site: suggestions hidden, the video keeps playing", async ({ h }) => {
  const embed = fixture("youtube/embed");
  await h.context.route(/^https:\/\/(www\.youtube\.com|www\.youtube-nocookie\.com)\/embed\//, html(embed));
  await h.context.route("https://news.example.test/**", html(`<!doctype html><html><body><h1>A news story</h1>
    <iframe id="a" width="640" height="360" src="https://www.youtube-nocookie.com/embed/sample01"></iframe>
    <iframe id="b" width="640" height="360" src="https://www.youtube.com/embed/sample02"></iframe></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://news.example.test/story");
  // Algone never runs on the host page itself.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-algone-show"))).toBe(false);
  for (const host of ["www.youtube-nocookie.com", "www.youtube.com"]) {
    const frame = page.frames().find((f) => f.url().startsWith(`https://${host}/embed/`))!;
    expect(frame, host).toBeTruthy();
    await frame.waitForFunction(() => document.documentElement.hasAttribute("data-algone-show"));
    expect(await frame.evaluate(() => document.documentElement.getAttribute("data-algone-route"))).toBe("embed");
    for (const s of ["#more-videos", "#recs", "#pause-overlay", "#endscreen", "a.media-item-thumbnail-container"]) {
      expect(await shownIn(frame, s), `${host} ${s} must be hidden`).toBe(false);
    }
    for (const s of ["video.html5-main-video", "#title", "#watch-on", "#play"]) {
      expect(await shownIn(frame, s), `${host} ${s} must stay`).toBe(true);
    }
    await playInFrame(frame);
    await page.waitForTimeout(1500);
    const v = await frame.evaluate(() => {
      const el = document.querySelector("video")!;
      return { paused: el.paused, t: el.currentTime };
    });
    expect(v.paused, `${host} video must keep playing`).toBe(false);
    expect(v.t).toBeGreaterThan(0.3);
    // No Algone panels inside someone else's page.
    expect(await frame.evaluate(() => document.querySelectorAll("iframe[data-algone-panel]").length)).toBe(0);
  }
});

test("Twitch clip feed: the clip loops, so the feed cannot move on by itself", async ({ h }) => {
  await h.context.route("https://www.twitch.tv/**", html(fixture("twitch/clip")));
  const page = await h.context.newPage();
  await page.goto("https://www.twitch.tv/examplechannel/clip/ExampleClipSlug");
  await waitAttrs(page);
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('section[aria-label="Clips"] video')?.loop)).toBe(true);
});

/** Opens a channel page and waits out the few seconds after load in which moves are the site's own. */
async function settledChannel(h: Harness, url: string, name: string): Promise<Page> {
  await h.context.route(`https://${new URL(url).host}/**`, html(fixture(name)));
  const page = await h.context.newPage();
  await page.goto(url);
  await waitAttrs(page);
  await page.waitForTimeout(5_300);
  return page;
}

const noticeLink = (page: Page) =>
  page.evaluate(() => document.querySelector("[data-algone-moved]")?.shadowRoot?.querySelector("a")?.getAttribute("href") ?? null);

for (const [site, origin, fixtureName] of [
  ["Twitch raid", "https://www.twitch.tv", "twitch/channel-raid"],
  ["Kick host", "https://kick.com", "kick/channel-host"],
] as const) {
  test(`${site}: a move to another channel nobody clicked is undone, with a notice`, async ({ h }) => {
    const page = await settledChannel(h, `${origin}/samplechannel`, fixtureName);
    // What the site's own router does when the raid or host countdown ends.
    await page.evaluate(() => history.pushState({}, "", "/otherchannel?referrer=raid"));
    await page.waitForURL((u) => u.pathname === "/samplechannel", { timeout: 8_000 });
    await page.waitForSelector('[data-algone-moved="go"]', { state: "attached", timeout: 8_000 });
    // The notice offers the channel, without the raid marker.
    expect(await noticeLink(page)).toBe(`${origin}/otherchannel`);
    expect(await shownIn(page, "[data-a-target=\"video-player\"] video, #video-player video")).toBe(true);
  });
}

test("Twitch: a channel the user clicks is never undone", async ({ h }) => {
  const page = await settledChannel(h, "https://www.twitch.tv/samplechannel", "twitch/channel-raid");
  // The site's router: a click changes the address in place.
  await page.evaluate(() => {
    document.querySelector("#other-link")!.addEventListener("click", (e) => {
      e.preventDefault();
      history.pushState({}, "", "/samplethird");
    });
  });
  await page.click("#other-link");
  await page.waitForTimeout(1_500);
  expect(new URL(page.url()).pathname).toBe("/samplethird");
  expect(await page.evaluate(() => !!document.querySelector("[data-algone-moved]"))).toBe(false);
});

test("Twitch: a page load the site's script starts is stopped before it happens", async ({ h }) => {
  const page = await settledChannel(h, "https://www.twitch.tv/samplechannel", "twitch/channel-raid");
  await page.evaluate(() => {
    location.href = "/otherchannel?referrer=raid";
  });
  await page.waitForTimeout(1_500);
  expect(new URL(page.url()).pathname).toBe("/samplechannel");
  expect(await noticeLink(page)).toBe("https://www.twitch.tv/otherchannel");
});

test("Twitch: with raids allowed in settings, the move goes through", async ({ h }) => {
  const settings = await getStorage(h, "settings");
  settings.sites.twitch.elements.raids = false;
  await setStorage(h, { settings });
  const page = await settledChannel(h, "https://www.twitch.tv/samplechannel", "twitch/channel-raid");
  expect(await shownIn(page, "#raid-banner")).toBe(true);
  await page.evaluate(() => history.pushState({}, "", "/otherchannel?referrer=raid"));
  await page.waitForTimeout(1_500);
  expect(new URL(page.url()).pathname).toBe("/otherchannel");
});

test("YouTube autoplay: switched off again when the player turns it back on", async ({ h }) => {
  await h.context.route("https://www.youtube.com/watch*", html(`<!doctype html><html><body>
    <div id="movie_player"><video class="html5-main-video"></video>
    <div class="ytp-autonav-toggle"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></div></div>
    <script>
      window.clicks = 0;
      const b = document.querySelector(".ytp-autonav-toggle-button");
      b.addEventListener("click", () => { window.clicks++; b.setAttribute("aria-checked", String(b.getAttribute("aria-checked") !== "true")); });
    </script></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/watch?v=sample01");
  await waitAttrs(page);
  const state = () => page.evaluate(() => document.querySelector(".ytp-autonav-toggle-button")!.getAttribute("aria-checked"));
  await expect.poll(state).toBe("false");
  // The next video: YouTube switches it back on.
  await page.evaluate(() => document.querySelector(".ytp-autonav-toggle-button")!.setAttribute("aria-checked", "true"));
  await expect.poll(state).toBe("false");
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(2);
});

test("YouTube autoplay: a switch that ignores the click is tried again only now and then, never in a loop", async ({ h }) => {
  await h.context.route("https://www.youtube.com/watch*", html(`<!doctype html><html><body>
    <div id="movie_player"><video class="html5-main-video"></video>
    <div class="ytp-autonav-toggle"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></div></div>
    <script>
      window.clicks = [];
      document.querySelector(".ytp-autonav-toggle-button").addEventListener("click", () => { window.clicks.push(performance.now()); });
    </script></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/watch?v=sample01");
  await waitAttrs(page);
  // DOM changes give the engine many chances to click again.
  for (let i = 0; i < 40; i++) {
    await page.evaluate((n) => document.body.append(String(n)), i);
    await page.waitForTimeout(250);
  }
  const clicks = await page.evaluate(() => (window as unknown as { clicks: number[] }).clicks);
  // About 10 s: the first click and a few spaced retries, at most 4 in 30 s.
  expect(clicks.length).toBeGreaterThanOrEqual(2);
  expect(clicks.length).toBeLessThanOrEqual(4);
  for (let i = 1; i < clicks.length; i++) expect(clicks[i] - clicks[i - 1]).toBeGreaterThan(2_400);
});

test("YouTube autoplay: a user who turns it on during a snooze is left alone; it goes off when the snooze ends", async ({ h }) => {
  await h.context.route("https://www.youtube.com/watch*", html(`<!doctype html><html><body>
    <div id="movie_player"><video class="html5-main-video"></video>
    <div class="ytp-autonav-toggle"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></div></div>
    <script>
      window.clicks = 0;
      const b = document.querySelector(".ytp-autonav-toggle-button");
      b.addEventListener("click", () => { window.clicks++; b.setAttribute("aria-checked", String(b.getAttribute("aria-checked") !== "true")); });
    </script></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/watch?v=sample01");
  await waitAttrs(page);
  const state = () => page.evaluate(() => document.querySelector(".ytp-autonav-toggle-button")!.getAttribute("aria-checked"));
  await expect.poll(state).toBe("false");
  const runtime = await getStorage(h, "runtime");
  runtime.snoozes.youtube = { until: Date.now() + 10 * 60_000 };
  await setStorage(h, { runtime });
  await page.waitForFunction(() => document.documentElement.getAttribute("data-algone-show")?.includes("youtube.autoplay"));
  // The switch shows again; the user turns autoplay on, and the page keeps changing.
  await page.click(".ytp-autonav-toggle-button");
  for (let i = 0; i < 10; i++) {
    await page.evaluate((n) => document.body.append(String(n)), i);
    await page.waitForTimeout(150);
  }
  expect(await state()).toBe("true");
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(2);
  // The snooze ends: the feed rules are back, so autoplay is switched off again.
  runtime.snoozes.youtube.until = Date.now() + 500;
  await setStorage(h, { runtime });
  await expect.poll(state, { timeout: 8_000 }).toBe("false");
});

test("YouTube autoplay: a site that turns the switch straight back on is not fought in a loop", async ({ h }) => {
  await h.context.route("https://www.youtube.com/watch*", html(`<!doctype html><html><body>
    <div id="movie_player"><video class="html5-main-video"></video>
    <div class="ytp-autonav-toggle"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></div></div>
    <script>
      window.clicks = 0;
      const b = document.querySelector(".ytp-autonav-toggle-button");
      b.addEventListener("click", () => {
        window.clicks++;
        b.setAttribute("aria-checked", "false");
        setTimeout(() => b.setAttribute("aria-checked", "true"), 20);
      });
    </script></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/watch?v=sample01");
  await waitAttrs(page);
  await page.waitForTimeout(2_000);
  const clicks = await page.evaluate(() => (window as unknown as { clicks: number }).clicks);
  expect(clicks).toBeGreaterThan(0);
  expect(clicks).toBeLessThanOrEqual(4);
});

test("Instagram: switching tabs in the page (For you, Following, Favorites) shows exactly the followed feeds", async ({ h }) => {
  await h.context.route("https://www.instagram.com/**", html(fixture("instagram/following")));
  const page = await h.context.newPage();
  await page.goto("https://www.instagram.com/");
  await waitAttrs(page);
  const posts = () => Promise.all(["#post1", "#post2"].map((s) => shownIn(page, s)));
  await expect.poll(posts).toEqual([false, false]);
  // The site's router, as when the user clicks the Following tab.
  await page.evaluate(() => {
    document.querySelector("#following-tab")!.addEventListener("click", (e) => {
      e.preventDefault();
      history.pushState({}, "", "/?variant=following");
    });
  });
  await page.click("#following-tab");
  await expect.poll(posts).toEqual([true, true]);
  await page.evaluate(() => history.pushState({}, "", "/?variant=favorites"));
  await expect.poll(posts).toEqual([true, true]);
  await page.goBack();
  await expect.poll(() => new URL(page.url()).search).toBe("?variant=following");
  await expect.poll(posts).toEqual([true, true]);
  await page.evaluate(() => history.pushState({}, "", "/"));
  await expect.poll(posts).toEqual([false, false]);
  expect(await shownIn(page, 'a[href="/direct/inbox/"]')).toBe(true);
});

test("YouTube autoplay: a click the player ignored while loading is tried again once it is ready", async ({ h }) => {
  // The real watch page (2026-12-09, logged out): Algone's first click comes about 1 s after load,
  // before the player listens, and the switch stays on.
  await h.context.route("https://www.youtube.com/watch*", html(`<!doctype html><html><body>
    <div id="movie_player"><video class="html5-main-video"></video>
    <div class="ytp-autonav-toggle"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></div></div>
    <script>
      window.clicks = 0;
      const ready = performance.now() + 2500;
      const b = document.querySelector(".ytp-autonav-toggle-button");
      b.addEventListener("click", () => {
        window.clicks++;
        if (performance.now() > ready) b.setAttribute("aria-checked", "false");
      });
      // The page keeps changing while the player loads.
      setInterval(() => document.body.append("."), 300);
    </script></body></html>`));
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/watch?v=sample01");
  await waitAttrs(page);
  const state = () => page.evaluate(() => document.querySelector(".ytp-autonav-toggle-button")!.getAttribute("aria-checked"));
  await expect.poll(state, { timeout: 10_000 }).toBe("false");
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBeLessThanOrEqual(4);
});
