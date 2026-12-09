// The live checks' own logic: which pages are planned, and how a page is judged.
import { describe, expect, it } from "vitest";
import { SITES } from "../../packages/rules/src/index";
// @ts-expect-error plain JavaScript module without types
import { actionsOf, judgePage, planSite, startFrameHost } from "../live/checks.mjs";

const yt = SITES.find((s) => s.id === "youtube")!;
const twitch = SITES.find((s) => s.id === "twitch")!;

describe("live checks", () => {
  it("plans YouTube's embedded players framed, played and paused", () => {
    const framed = planSite(yt).filter((p: { frame: boolean }) => p.frame);
    const hosts = new Set(framed.map((p: { host: string }) => p.host));
    expect(hosts).toEqual(new Set(["www.youtube.com", "www.youtube-nocookie.com"]));
    expect(framed.some((p: { action: unknown }) => actionsOf(p).includes("pause"))).toBe(true);
    expect(framed.some((p: { detectors: unknown[] }) => p.detectors.length > 0)).toBe(true);
    // The protected embed page is framed too: a bare embed shows YouTube's error 153.
    expect(framed.some((p: { protect: unknown[] }) => p.protect.length > 0)).toBe(true);
  });
  it("an action is one name or a list, run in order", () => {
    expect(actionsOf({})).toEqual([]);
    expect(actionsOf({ action: "seekEnd" })).toEqual(["seekEnd"]);
    expect(actionsOf({ action: ["pause", "seekEnd"] })).toEqual(["pause", "seekEnd"]);
  });
  it("a page that moved on by itself after playing to its end is a leak", () => {
    const page = { path: "/twitch/clip/One-x", action: "seekEnd", expect: [], protect: [], keep: [], detectors: [] };
    expect(judgePage(twitch, page, {}, undefined, { after: "/other/clip/Two-y" }).outcome).toBe("broken");
    expect(judgePage(twitch, page, {}, undefined, { after: "/twitch/clip/One-x" }).outcome).toBe("pass");
    const watch = { ...page, path: "/watch?v=a" };
    expect(judgePage(yt, watch, {}, undefined, { after: "/watch?v=b" }).reasons[0]).toMatch(/autoplay/);
  });
  it("the frame host serves only an https iframe, with the address escaped", async () => {
    const host = await startFrameHost();
    try {
      const ok = await (await fetch(host.url("https://www.youtube-nocookie.com/embed/x?a=1&b=\"<"))).text();
      expect(ok).toContain('src="https://www.youtube-nocookie.com/embed/x?a=1&amp;b="');
      expect((await fetch(host.url("javascript:alert(1)"))).status).toBe(404);
    } finally {
      await host.close();
    }
  });
});
