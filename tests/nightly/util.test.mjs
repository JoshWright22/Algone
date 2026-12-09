// Unit tests for the nightly's helpers: check parsers, usage gate, leak grep, never-weaken guard, CSV.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { allowedFiles, agentPrompt } from "./lib/agent.mjs";
import { siteDomains } from "./lib/profile-copy.mjs";
import { CSV_HEADER, csvLine, leakHits, mergeOutcomes, parseChromiumResults, parseFirefoxOutput, parsePace, scrub, weakened } from "./lib/util.mjs";

const sites = ["youtube", "reddit", "x"].map((id) => JSON.parse(readFileSync(`packages/rules/sites/${id}.json`, "utf8")));

describe("check parsers", () => {
  it("reads tests/live results", () => {
    const r = parseChromiumResults({
      sites: {
        youtube: { outcome: "broken", probes: [
          { path: "/", outcome: "broken", reason: "home: no selector matches; Subscriptions link: hidden by Algone", viewport: "desktop" },
          { path: "/watch?v=x", outcome: "pass", reason: "", viewport: "desktop" },
        ] },
        reddit: { outcome: "pass", probes: [{ path: "/", outcome: "pass", reason: "" }] },
      },
    }, sites);
    expect(r.youtube.failures).toEqual([
      expect.objectContaining({ element: "home", kind: "missing", path: "/", viewport: "desktop" }),
      expect.objectContaining({ kind: "protected", label: "Subscriptions link" }),
    ]);
    expect(r.reddit.failures).toEqual([]);
  });

  it("reads tests/firefox/live output and ignores what Firefox calls inconclusive", () => {
    const r = parseFirefoxOutput([
      "youtube    broken       /: home still visible; /results?search_query=music: Search box was hidden",
      "reddit     inconclusive /: login or bot wall",
      "x          pass         ",
      "noise line",
    ].join("\n"), sites);
    expect(r.youtube.outcome).toBe("broken");
    expect(r.youtube.failures.map((f) => f.kind)).toEqual(["visible", "protected"]);
    expect(r.reddit).toEqual({ outcome: "inconclusive", failures: [] });
    expect(r.x.outcome).toBe("pass");
  });

  it("reads the JSON of tests/firefox/live (pages with reasons)", () => {
    const r = parseChromiumResults({ sites: { youtube: { outcome: "broken", pages: [
      { path: "/", viewport: "desktop", outcome: "broken", reasons: ["home: no selector matches", "Subscriptions link: not on the page", "leak: Shorts (2 visible, in main)"] },
    ] } } }, sites);
    expect(r.youtube.failures.map((f) => f.kind)).toEqual(["missing", "other"]);
  });

  it("merges sources, broken first", () => {
    const m = mergeOutcomes(["chromium", { youtube: { outcome: "pass", failures: [] } }], ["firefox", { youtube: { outcome: "broken", failures: [{ kind: "visible" }] } }], ["signed-in", null]);
    expect(m.youtube.outcome).toBe("broken");
    expect(m.youtube.failures[0].source).toBe("firefox");
    expect(m.youtube.sources).toEqual({ chromium: "pass", firefox: "broken" });
  });
});

describe("usage gate", () => {
  it("allows one agent only ahead or on pace", () => {
    expect(parsePace("AHEAD: used 20% vs expected 39%, up to 2 Claude agents at once").allowed).toBe(true);
    expect(parsePace("ON PACE: used 41% vs expected 39%; up to 1 Claude agents at once").allowed).toBe(true);
    expect(parsePace("ON PACE: used 41% vs expected 39%; up to 0 Claude agents at once (1 active)").allowed).toBe(false);
    expect(parsePace("BEHIND: used 70% vs expected 50%").allowed).toBe(false);
    expect(parsePace("RESERVE: used 86%").allowed).toBe(false);
    expect(parsePace("HARD STOP: used 96%").allowed).toBe(false);
    expect(parsePace("").allowed).toBe(false);
  });
});

describe("leak grep", () => {
  it("flags private data on added lines only", () => {
    const home = homedir();
    expect(leakHits(`+ "selector": "a[href*=x]"\n- "${home}"`)).toEqual([]);
    expect(leakHits(`+ "${home}\\\\file"`).length).toBeGreaterThan(0);
    expect(leakHits('+ "notes": "someone@example.com"').length).toBeGreaterThan(0);
    expect(leakHits('+ "x": "[id*=cookie]"').length).toBeGreaterThan(0);
    expect(leakHits('+ "x": "ProjectName"', ["projectname"]).length).toBe(1);
  });
  it("scrubs notes", () => {
    expect(scrub(`failed at ${homedir()}\\x.json for a@b.com`)).not.toMatch(/Users|@b\.com/);
  });
});

describe("never weaken a rule", () => {
  const before = sites[0];
  const clone = () => JSON.parse(JSON.stringify(before));
  it("accepts an added selector", () => {
    const after = clone();
    after.elements[0].selectors.push("ytd-browse-v2");
    expect(weakened(before, after)).toEqual([]);
  });
  it("refuses removals and narrowing", () => {
    const a = clone();
    a.elements[0].selectors.shift();
    expect(weakened(before, a)).toContain("home: selector removed");
    const b = clone();
    b.elements[0].class = "extra";
    expect(weakened(before, b).length).toBe(1);
    const c = clone();
    c.probes[0].expect = [];
    expect(weakened(before, c).some((w) => w.includes("narrowed"))).toBe(true);
    const d = clone();
    d.protected.pop();
    expect(weakened(before, d).some((w) => w.startsWith("protected"))).toBe(true);
  });
});

describe("agent brief and log", () => {
  it("limits the agent to the broken sites' files", () => {
    const ok = allowedFiles(["youtube"]);
    expect(ok("packages/rules/sites/youtube.json")).toBe(true);
    expect(ok("tests/fixtures/youtube/home.html")).toBe(true);
    expect(ok("packages/rules/sites/reddit.json")).toBe(false);
    expect(ok("apps/extension/src/x.ts")).toBe(false);
    const p = agentPrompt({ youtube: [{ source: "chromium", viewport: "desktop", path: "/", text: "home: no selector matches" }] }, { snapshots: { youtube: ["local-snapshots/nightly/youtube/broken.json"] } });
    expect(p).toContain("Never weaken a rule");
    expect(p).toContain("RESERVE");
    expect(p).toContain("packages/rules/sites/youtube.json");
  });
  it("writes one CSV line with the agreed columns", () => {
    expect(CSV_HEADER.split(",")).toHaveLength(10);
    const line = csvLine({ sites: 19, passed: 15, broken: 2, repairedScript: ["youtube"], repairedAgent: [], stillBroken: ["x"], commit: "abc123", notes: 'dry-run, "quoted"' }, new Date(2026, 11, 9, 3, 31));
    expect(line).toBe("2026-12-09,03:31,19,15,2,youtube,,x,abc123,dry-run quoted");
  });
  it("copies cookies only for the allowed sites' own domains", () => {
    const all = siteDomains(sites);
    expect(all).toContain("youtube.com");
    expect(all.some((x) => x.includes("google"))).toBe(false);
    const reddit = siteDomains(sites, ["reddit"]);
    expect(reddit).toEqual(["reddit.com"]);
    expect(siteDomains(sites, [])).toEqual([]);
  });
  it("keeps the signed-in pass off unless signed_in_sites names sites", async () => {
    const { nightlyConfig } = await import("./lib/config.mjs");
    const { copySignedInProfile } = await import("./lib/profile-copy.mjs");
    const here = process.cwd();
    expect(nightlyConfig({ cookie_profile: here }).cookieProfile).toBe(null);
    expect(nightlyConfig({ cookie_profile: here, signed_in_sites: [] }).signedInSites).toEqual([]);
    expect(nightlyConfig({ cookie_profile: here, signed_in_sites: ["hackernews"] }).signedInSites).toEqual(["hackernews"]);
    await expect(copySignedInProfile(here, sites, undefined)).rejects.toThrow(/no sites allowed/);
  });
});

describe("silent, ad-blocked browsers only", () => {
  it("refuses Firefox without uBlock Origin", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ublockXpi } = await import("./lib/adblock.mjs");
    const dir = mkdtempSync(join(tmpdir(), "algone-test-"));
    const saved = [process.env.LOCALAPPDATA, process.env.UBLOCK_XPI];
    process.env.LOCALAPPDATA = dir;
    delete process.env.UBLOCK_XPI;
    try {
      expect(() => ublockXpi({})).toThrow(/uBlock Origin/);
    } finally {
      process.env.LOCALAPPDATA = saved[0];
      if (saved[1]) process.env.UBLOCK_XPI = saved[1];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs the live checks only through a muted launcher with uBlock Origin", async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { liveChecksAreSafe } = await import("./lib/adblock.mjs");
    const dir = mkdtempSync(join(tmpdir(), "algone-test-"));
    try {
      mkdirSync(join(dir, "tests/live"), { recursive: true });
      mkdirSync(join(dir, "tests/firefox"), { recursive: true });
      writeFileSync(join(dir, "tests/live/run.mjs"), 'import { x } from "./browsers.mjs";');
      writeFileSync(join(dir, "tests/firefox/live.mjs"), "plain");
      expect(liveChecksAreSafe(dir).ok).toBe(false);
      writeFileSync(join(dir, "tests/live/browsers.mjs"), 'const a = ["--mute-audio"]; const b = { "media.volume_scale": "0.0" }; // uBlock');
      expect(liveChecksAreSafe(dir).ok).toBe(false);
      writeFileSync(join(dir, "tests/firefox/live.mjs"), 'import { y } from "../live/browsers.mjs";');
      expect(liveChecksAreSafe(dir).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
