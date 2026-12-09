// Unit tests for the nightly's scripted repair: the candidate generator and the scorer, pure and
// against stored fixture pages in headless Chromium.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  descriptorFromSelectors,
  fromDescriptor,
  fromOldSelectors,
  isHashed,
  publishable,
  scoreCandidates,
  selectorFeatures,
  similarity,
  stablePrefix,
} from "./lib/candidates.mjs";
import { chromiumSession } from "./lib/browser.mjs";
import { findRepair } from "./lib/repair.mjs";

const site = (id) => JSON.parse(readFileSync(`packages/rules/sites/${id}.json`, "utf8"));
const fixture = (name) => readFileSync(`tests/fixtures/${name}.html`, "utf8");

describe("selector pieces", () => {
  it("spots generated class names and keeps real ones", () => {
    for (const h of ["css-175oi2r", "x1lliihq", "Feed_container__x7Yz2", "_a9zs", "sc-bdVaJa"]) expect(isHashed(h), h).toBe(true);
    for (const s of ["ytd-rich-grid-renderer", "style-scope", "primaryColumn", "shreddit-feed", "col-12", "h-full", "feed"]) expect(isHashed(s), s).toBe(false);
  });

  it("keeps the stable prefix of a CSS-module class", () => {
    expect(stablePrefix("Feed_container__x7Yz2")).toBe("Feed_container__");
    expect(stablePrefix("css-175oi2r")).toBe(null);
  });

  it("reads tags, attributes and :has() bodies", () => {
    const f = selectorFeatures('ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]) a[href^="/feed"]');
    expect(f.compounds).toHaveLength(2);
    expect(f.tags).toEqual(["ytd-rich-section-renderer", "a"]);
    expect(f.has).toEqual(["ytd-rich-shelf-renderer[is-shorts]"]);
    expect(f.attrs).toContainEqual({ name: "href", op: "^=", value: "/feed" });
  });

  it("loosens old selectors without hashed parts", () => {
    const out = fromOldSelectors(['#subgrid-container shreddit-gallery-carousel', 'div.Feed_container__x7Yz2', '[data-testid="primaryColumn"] section']);
    expect(out).toContain("shreddit-gallery-carousel");
    expect(out).toContain('div[class*="Feed_container__"]');
    expect(out).not.toContain("section"); // a bare common tag is too broad to publish
    expect(out.every(publishable)).toBe(true);
  });

  it("never offers a selector the rule validator would reject", () => {
    expect(publishable("body")).toBe(false);
    expect(publishable("a, b")).toBe(false);
    expect(publishable('a[href="x"]')).toBe(true);
    expect(publishable("div:has(a")).toBe(false);
    const d = { tag: "div", classes: ["x1lliihq"], attrs: { "data-testid": "feed", role: "main", "aria-label": "Home" }, childSig: ["article[data-testid=tweet]"], ancestors: [{ tag: "main", attrs: { role: "main" } }] };
    const c = fromDescriptor(d);
    expect(c).toContain('div[data-testid="feed"]');
    expect(c).toContain('div[data-testid="feed"]:has(article[data-testid="tweet"])');
    expect(c.some((s) => s.includes("x1lliihq"))).toBe(false);
    expect(fromDescriptor(d, { allowAria: false }).some((s) => s.includes("aria-label"))).toBe(false);
    expect(c.every(publishable)).toBe(true);
  });

  it("turns old selectors into a partial description", () => {
    const d = descriptorFromSelectors(['ytd-browse[page-subtype="home"]']);
    expect(d.tag).toBe("ytd-browse");
    expect(d.attrs["page-subtype"]).toBe("home");
    expect(similarity(d, { tag: "ytd-browse", attrs: { "page-subtype": "home", role: "main" } })).toBe(1);
    expect(similarity(d, { tag: "ytd-browse", attrs: { "page-subtype": "watch" } })).toBeLessThan(1);
  });
});

describe("scorer", () => {
  const base = { count: 1, hitsTarget: true, targetSimilarity: 0.9, broad: false, protectedHit: null };
  it("prefers a unique stable selector", () => {
    const { best } = scoreCandidates([
      { ...base, selector: '[class*="Feed_"]', count: 6 },
      { ...base, selector: 'div[data-testid="feed"]' },
    ]);
    expect(best.selector).toBe('div[data-testid="feed"]');
  });
  it("keeps keying on the old selector's attribute, not a landmark role", () => {
    const { best } = scoreCandidates([
      { ...base, selector: 'ytd-browse[role="main"]' },
      { ...base, selector: 'ytd-browse[page-subtype="home"]' },
    ], { oldAttrNames: ["page-subtype"] });
    expect(best.selector).toBe('ytd-browse[page-subtype="home"]');
  });
  it("refuses protected, broad, missed and empty matches", () => {
    const { best, scored } = scoreCandidates([
      { ...base, selector: "x-a", protectedHit: "yt-searchbox" },
      { ...base, selector: "x-b", broad: true },
      { ...base, selector: "x-c", hitsTarget: false },
      { ...base, selector: "x-d", count: 0 },
      { ...base, selector: "x-e", targetSimilarity: 0.2 },
    ]);
    expect(best).toBe(null);
    expect(scored.map((s) => s.reason)).toEqual(expect.arrayContaining(["would hide protected: yt-searchbox", "too broad", "misses the element", "matches nothing"]));
  });
});

describe("repair against fixture pages", () => {
  let s;
  beforeAll(async () => {
    s = await chromiumSession({ offline: true });
  }, 60_000);
  afterAll(async () => {
    await s?.close();
  });

  const youtubeHome = () => site("youtube").elements.find((e) => e.id === "home");

  async function lastGoodFor(html, element) {
    await s.setContent(html);
    const d = await s.run("describeElements", { elements: { [element.id]: element.selectors }, allowAria: true });
    return d[element.id];
  }

  it("finds the YouTube home feed again after the site renames it", async () => {
    const html = fixture("youtube/home");
    const el = youtubeHome();
    const lastGood = await lastGoodFor(html, el);
    expect(lastGood.length).toBeGreaterThan(0);
    // Break it on purpose: the page-subtype the rule keys on changes.
    const broken = html.replace('page-subtype="home"', 'page-subtype="home-feed-v2" data-fixture-mark="feed"');
    await s.setContent(broken);
    expect(await s.run("anyMatch", { selectors: el.selectors })).toBe(false);
    const r = await findRepair(s, { element: el, lastGood, protectedHere: ["yt-searchbox", "#guide"] });
    expect(r.best, JSON.stringify(r.scored.slice(0, 4))).not.toBe(null);
    // The replacement matches the renamed node and only it.
    await s.setContent(broken);
    const hit = await s.run("describeElements", { elements: { x: [r.best.selector] }, allowAria: true });
    expect(hit.x[0].attrs["data-fixture-mark"]).toBe("feed");
    expect(r.best.count).toBe(1);
  }, 60_000);

  it("works without a stored last-good snapshot", async () => {
    const el = youtubeHome();
    const broken = fixture("youtube/home").replace('page-subtype="home"', 'page-subtype="home-v2" data-fixture-mark="feed"');
    await s.setContent(broken);
    const r = await findRepair(s, { element: el, lastGood: null });
    expect(r.best).not.toBe(null);
    await s.setContent(broken);
    // With less to go on it may pick the feed's own inner container, which hides the same thing.
    expect(await s.run("anyMatch", { selectors: [`[data-fixture-mark="feed"] ${r.best.selector}`, `[data-fixture-mark="feed"]:is(${r.best.selector})`] })).toBe(true);
    // And nothing outside the feed.
    const outside = await s.run("measureCandidates", { candidates: [r.best.selector], protectedSelectors: ["#guide", "#masthead"], mark: "data-x" });
    expect(outside[0].protectedHit).toBe(null);
  }, 60_000);

  it("refuses a replacement that would hide a protected element", async () => {
    const html = fixture("youtube/home");
    const el = youtubeHome();
    const lastGood = await lastGoodFor(html, el);
    // The search box now lives inside the feed container, so hiding the container would hide it.
    const broken = html
      .replace('page-subtype="home"', 'page-subtype="home-v2"')
      .replace(/(<ytd-browse [^>]*>)/, '$1<yt-searchbox id="moved-search"></yt-searchbox>');
    await s.setContent(broken);
    const r = await findRepair(s, { element: el, lastGood, protectedHere: ["yt-searchbox"] });
    const refused = r.scored.filter((c) => c.reason === "would hide protected: yt-searchbox");
    expect(refused.length).toBeGreaterThan(0);
    if (r.best) {
      await s.setContent(broken);
      const contains = await s.run("measureCandidates", { candidates: [r.best.selector], protectedSelectors: ["yt-searchbox"], mark: "data-x" });
      expect(contains[0].protectedHit).toBe(null);
    }
  }, 60_000);

  // A hand-written page in the shape of a custom-element feed (Reddit-like).
  const feedPage = (feedTag) => `<!doctype html><html><body>
    <header><reddit-search-large></reddit-search-large><a href="/r/popular">x</a></header>
    <nav><shreddit-sidebar-nav></shreddit-sidebar-nav></nav>
    <main id="main-content"><${feedTag} data-fixture-mark="feed">${"<article><shreddit-post></shreddit-post></article>".repeat(8)}</${feedTag}></main>
    <aside><shreddit-gallery-carousel></shreddit-gallery-carousel></aside></body></html>`;
  const redditLike = { id: "home", class: "algorithmic", selectors: ["shreddit-feed"] };

  it("follows a renamed custom element without a last-good record", async () => {
    await s.setContent(feedPage("shreddit-feed-v2"));
    const r = await findRepair(s, { element: redditLike, lastGood: null, protectedHere: ["reddit-search-large"] });
    expect(r.best?.selector).toBe("shreddit-feed-v2");
  }, 60_000);

  it("refuses to guess when nothing on the page is close enough", async () => {
    await s.setContent(feedPage("reddit-stream"));
    const r = await findRepair(s, { element: redditLike, lastGood: null, protectedHere: ["reddit-search-large"] });
    expect(r.best).toBe(null);
  }, 60_000);

  it("finds a renamed element from its last-good record even with a new name", async () => {
    await s.setContent(feedPage("shreddit-feed"));
    const lastGood = await s.run("describeElements", { elements: { home: ["shreddit-feed"] }, allowAria: true });
    await s.setContent(feedPage("reddit-stream"));
    const r = await findRepair(s, { element: redditLike, lastGood: lastGood.home, protectedHere: ["reddit-search-large"] });
    expect(r.best, JSON.stringify(r.scored.slice(0, 3))).not.toBe(null);
    expect(await s.run("anyMatch", { selectors: [`${r.best.selector}[data-fixture-mark]`, `[data-fixture-mark] ${r.best.selector}`] })).toBe(true);
    expect(r.best.selector).not.toMatch(/shreddit-post|article/);
  }, 60_000);

  it("checks the site's other protected pages too", async () => {
    const el = youtubeHome();
    const html = fixture("youtube/home");
    const lastGood = await lastGoodFor(html, el);
    const broken = html.replace('page-subtype="home"', 'page-subtype="home-v2"');
    // A stand-in "other page": the same markup with the search box inside every ytd-browse.
    const other = broken.replace(/(<ytd-browse [^>]*>)/, "$1<yt-searchbox></yt-searchbox>");
    const pages = { "https://example.test/other": other, "https://example.test/home": broken };
    const session = {
      ...s,
      open: async (url) => {
        await s.setContent(pages[url]);
        return { status: 200 };
      },
    };
    await s.setContent(broken);
    const r = await findRepair(session, { element: el, lastGood, otherPages: [{ url: "https://example.test/other", selectors: ["yt-searchbox"] }] });
    // Every candidate that hits ytd-browse contains the search box on the other page.
    for (const c of r.scored.filter((x) => x.score >= 0)) expect(c.selector.startsWith("ytd-browse")).toBe(false);
    expect(r.scored.some((c) => String(c.reason).includes("on /other"))).toBe(true);
  }, 60_000);
});
