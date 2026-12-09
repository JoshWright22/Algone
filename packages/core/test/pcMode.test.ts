import { SITES } from "@algone/rules";
import { describe, expect, it } from "vitest";
import {
  applyPcMode, computeView, decideUrl, defaultRuntime, defaultSettings, hostMatches, MODES, parseHostReply,
  pathMatches, type PcMode, type PcState,
} from "../src/index";

const NOW = new Date(2026, 11, 8, 12).getTime();
const blocked = (mode: PcMode, url: string, extra: Partial<PcState> = {}) =>
  decideUrl(url, { mode, ...extra }, MODES).block;

describe("pattern matching", () => {
  it("matches hosts and their subdomains only", () => {
    expect(hostMatches("www.youtube.com", "youtube.com")).toBe(true);
    expect(hostMatches("youtube.com", "youtube.com")).toBe(true);
    expect(hostMatches("notyoutube.com", "youtube.com")).toBe(false);
    expect(hostMatches("youtube.com.evil.net", "youtube.com")).toBe(false);
    expect(hostMatches("WWW.YouTube.com.", "youtube.com")).toBe(true);
  });
  it("matches paths by segment", () => {
    expect(pathMatches("/", "/")).toBe(true);
    expect(pathMatches("/watch", "/")).toBe(false);
    expect(pathMatches("/r/foo/comments/abc/title/", "/r/*/comments/**")).toBe(true);
    expect(pathMatches("/r/foo", "/r/*/comments/**")).toBe(false);
    expect(pathMatches("/r/foo/comments", "/r/*/comments/**")).toBe(true);
    expect(pathMatches("/@someone", "/@*")).toBe(true);
    expect(pathMatches("/@someone/shorts", "/@*")).toBe(false);
    expect(pathMatches("/shorts/x", "/watch")).toBe(false);
    expect(pathMatches("/Watch", "/watch")).toBe(true);
  });
});

describe("money mode", () => {
  it("keeps YouTube search, watch and channels; blocks Shorts and trending", () => {
    expect(blocked("money", "https://www.youtube.com/results?search_query=rust")).toBe(false);
    expect(blocked("money", "https://www.youtube.com/watch?v=abc")).toBe(false);
    expect(blocked("money", "https://www.youtube.com/")).toBe(false);
    expect(blocked("money", "https://www.youtube.com/@fireship")).toBe(false);
    expect(blocked("money", "https://m.youtube.com/watch?v=abc")).toBe(false);
    expect(blocked("money", "https://www.youtube.com/shorts/abc")).toBe(true);
    expect(blocked("money", "https://www.youtube.com/@fireship/shorts")).toBe(true);
    expect(blocked("money", "https://www.youtube.com/feed/trending")).toBe(true);
    expect(blocked("money", "https://www.youtube.com/gaming")).toBe(true);
  });
  it("keeps Reddit threads and search; blocks the front page and listings", () => {
    expect(blocked("money", "https://www.reddit.com/r/rust/comments/abc/some_title/")).toBe(false);
    expect(blocked("money", "https://www.reddit.com/search/?q=borrow+checker")).toBe(false);
    expect(blocked("money", "https://old.reddit.com/r/rust/comments/abc/")).toBe(false);
    expect(blocked("money", "https://www.reddit.com/r/rust/s/AbC123")).toBe(false);
    expect(blocked("money", "https://www.reddit.com/")).toBe(true);
    expect(blocked("money", "https://www.reddit.com/r/popular/")).toBe(true);
    expect(blocked("money", "https://www.reddit.com/r/all")).toBe(true);
    expect(blocked("money", "https://www.reddit.com/r/rust/")).toBe(true);
    expect(blocked("money", "https://www.reddit.com/r/rust/top/?t=week")).toBe(true);
    expect(blocked("money", "https://www.reddit.com/user/someone")).toBe(true);
  });
  it("blocks pure feed sites and allows work sites", () => {
    for (const u of ["https://www.twitch.tv/", "https://x.com/home", "https://www.instagram.com/p/x", "https://store.steampowered.com/"]) {
      expect(blocked("money", u)).toBe(true);
    }
    for (const u of ["https://github.com/JoshWright22", "https://docs.python.org/3/", "https://calendar.google.com/", "https://steampowered.com/"]) {
      expect(blocked("money", u)).toBe(false);
    }
  });
  it("keeps Discord DMs and servers, blocks Discover", () => {
    expect(blocked("money", "https://discord.com/channels/@me")).toBe(false);
    expect(blocked("money", "https://discord.com/channels/123/456")).toBe(false);
    expect(blocked("money", "https://discord.com/discovery/servers")).toBe(true);
  });
  it("lets a task add and remove pages", () => {
    expect(blocked("money", "https://www.twitch.tv/somestream", { allow: ["twitch.tv/somestream"] })).toBe(false);
    expect(blocked("money", "https://www.twitch.tv/other", { allow: ["twitch.tv/somestream"] })).toBe(true);
    expect(blocked("money", "https://github.com/", { block: ["github.com"] })).toBe(true);
  });
});

describe("draw mode", () => {
  it("allows drawing references and blocks everything else", () => {
    expect(blocked("draw", "https://line-of-action.com/practice-tools/figure-drawing")).toBe(false);
    expect(blocked("draw", "https://www.google.com/search?q=hand+reference&tbm=isch")).toBe(false);
    expect(blocked("draw", "https://www.pinterest.com/search/pins/?q=gesture")).toBe(false);
    expect(blocked("draw", "https://www.pinterest.com/")).toBe(true);
    expect(blocked("draw", "https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(blocked("draw", "https://www.reddit.com/r/learnart/comments/x/")).toBe(true);
    expect(blocked("draw", "https://github.com/")).toBe(true);
    expect(blocked("draw", "https://www.google.com/")).toBe(true);
    expect(blocked("draw", "https://accounts.google.com/signin")).toBe(false);
  });
});

describe("fun mode", () => {
  it("blocks nothing", () => {
    for (const u of ["https://www.twitch.tv/", "https://www.reddit.com/", "https://www.youtube.com/shorts/x"]) {
      expect(blocked("fun", u)).toBe(false);
    }
  });
});

describe("pages off the web", () => {
  it("are never blocked", () => {
    for (const u of ["about:blank", "moz-extension://abc/blocked.html", "file:///C:/x.html", "not a url"]) {
      expect(blocked("draw", u)).toBe(false);
    }
  });
});

describe("applyPcMode", () => {
  const state = (mode: PcMode): PcState => ({ mode, since: "", source: "host" });
  it("forces every feed off in strict modes, even after a snooze, break or Tuned", () => {
    let s = defaultSettings(SITES);
    s.sites.youtube = { ...s.sites.youtube!, mode: "tuned", elements: { home: false, comments: true } };
    s.sites.twitch = { ...s.sites.twitch!, enabled: false };
    s = { ...s, breakUntil: NOW + 3_600_000 };
    const r = { ...defaultRuntime(), snoozes: { reddit: { until: NOW + 600_000 } } };
    const out = applyPcMode(s, r, state("money"), MODES, SITES);
    for (const rule of SITES) expect(computeView(out.settings, out.runtime, rule, NOW).show).toEqual([]);
    expect(out.settings.sites.youtube?.elements.comments).toBe(true);
    expect(out.settings.sites.twitch?.enabled).toBe(true);
  });
  it("changes nothing in Fun or with no mode", () => {
    const s = defaultSettings(SITES);
    const r = defaultRuntime();
    expect(applyPcMode(s, r, state("fun"), MODES, SITES).settings).toBe(s);
    expect(applyPcMode(s, r, null, MODES, SITES).settings).toBe(s);
  });
});

describe("parseHostReply", () => {
  it("accepts a good reply and drops junk", () => {
    expect(parseHostReply({ mode: "money", since: "2026-12-08 20:14", task: "Fix CI", allow: ["a.com", 3] })).toEqual({
      mode: "money", since: "2026-12-08 20:14", task: "Fix CI", allow: ["a.com"],
    });
    expect(parseHostReply({ mode: "sleep" })).toBeNull();
    expect(parseHostReply("money")).toBeNull();
    expect(parseHostReply(null)).toBeNull();
  });
});

describe("modes file", () => {
  it("has the three modes with valid shapes", () => {
    for (const m of ["draw", "money", "fun"] as const) {
      const c = MODES.modes[m];
      expect(c.label).toBeTruthy();
      expect(["allow", "block"]).toContain(c.default);
      for (const [host, r] of Object.entries(c.paths)) {
        expect(host).not.toContain("/");
        for (const p of [...(r.allow ?? []), ...(r.block ?? [])]) expect(p.startsWith("/")).toBe(true);
      }
    }
  });
});

describe("feed-only pages (live checks 2026-12-08)", () => {
  it("Fun keeps sites open but closes pages that are only a feed", () => {
    for (const u of [
      "https://x.com/explore", "https://x.com/i/grok", "https://www.instagram.com/reels/abc/",
      "https://www.tiktok.com/foryou", "https://www.tiktok.com/explore", "https://www.facebook.com/watch/",
    ]) expect(blocked("fun", u)).toBe(true);
    for (const u of [
      "https://x.com/home", "https://x.com/someone/status/1", "https://www.instagram.com/direct/inbox/",
      "https://www.tiktok.com/@someone/video/1", "https://www.twitch.tv/", "https://www.youtube.com/shorts/abc",
    ]) expect(blocked("fun", u)).toBe(false);
  });
  it("Money closes GitHub and LinkedIn feed pages and keeps the work pages", () => {
    for (const u of ["https://github.com/trending", "https://github.com/dashboard-feed", "https://www.linkedin.com/news/story/x", "https://www.linkedin.com/games/"]) {
      expect(blocked("money", u)).toBe(true);
    }
    for (const u of ["https://github.com/JoshWright22/Algone/pulls", "https://www.linkedin.com/jobs/"]) expect(blocked("money", u)).toBe(false);
  });
});
