import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileSiteCss, siteMap, validateSite } from "../src/index";

const discord = siteMap().discord!;
const el = (id: string) => discord.elements.find((e) => e.id === id)!;

describe("discord rules", () => {
  it("is registered and valid", () => {
    expect(discord.hosts).toEqual(["discord.com"]);
    expect(validateSite(discord)).toEqual([]);
  });

  it("keeps at least two alternative selectors per element", () => {
    // Discord's class names are hashed and change on redeploys, so one selector is one break away.
    for (const e of discord.elements) expect(e.selectors.length, e.id).toBeGreaterThanOrEqual(2);
  });

  it("matches hashed classes only by their stable prefix", () => {
    for (const e of discord.elements) {
      for (const s of e.selectors) {
        // A class selector like .listItem_rwEpIL would break on the next Discord build.
        expect(s, `${e.id}: ${s}`).not.toMatch(/\.[A-Za-z]+_[A-Za-z0-9_-]{5,}/);
        for (const m of s.matchAll(/\[class\*="([^"]+)"\]/g)) expect(m[1], `${e.id}: ${s}`).toMatch(/^[A-Za-z]+_$/);
      }
    }
  });

  it("starts the pull-in parts hidden and channel unreads visible", () => {
    const algorithmic = discord.elements.filter((e) => e.class === "algorithmic").map((e) => e.id);
    expect(algorithmic).toEqual(
      expect.arrayContaining(["serverUnreads", "serverBadges", "discover", "discoverPages", "nitroShopQuests", "storePages", "activeNow", "upsells"]),
    );
    expect(el("channelUnreads").class).toBe("extra");
  });

  it("never targets direct messages or the composer", () => {
    for (const e of discord.elements) {
      for (const s of e.selectors) {
        expect(s, `${e.id}: ${s}`).not.toMatch(/@me|role="textbox"|data-slate-editor|people-list|User Settings/);
        // Server-bar rules stay inside the Servers group, never the Direct Messages group above it.
        if (s.includes("guildsnav") && /Badge_|item_/.test(s)) {
          expect(s, `${e.id}: ${s}`).toMatch(/guildSeparator_|aria-label="Servers"/);
        }
      }
    }
  });

  it("gates whole-page hiding on the Discover and store routes", () => {
    expect(el("discoverPages").routes).toEqual(["discovery"]);
    expect(el("storePages").routes).toEqual(["store"]);
    const css = compileSiteCss(discord);
    for (const line of css.split("\n").filter((l) => l.includes('[class*="page_"]'))) {
      expect(line).toMatch(/data-algone-route~="(discovery|store)"/);
    }
  });

  it("has a logged-in probe and login walls for the live check", () => {
    const probe = discord.probes[0]!;
    expect(probe.needsLogin).toBe(true);
    expect(probe.expect).toContain("serverUnreads");
    expect(discord.walls.length).toBeGreaterThan(0);
  });

  it("ships fixtures with only made-up ids", () => {
    const dir = "tests/fixtures/discord";
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".html"))) {
      const html = readFileSync(`${dir}/${f}`, "utf8");
      expect(html.startsWith("<!-- hand-built -->"), f).toBe(true);
      for (const m of html.matchAll(/\d{9,}/g)) expect(m[0], `${f} has a real-looking id`).toMatch(/^[1-4]0{6,}\d$/);
    }
  });
});
