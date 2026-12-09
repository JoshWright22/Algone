import { siteMap } from "@algone/rules";
import { describe, expect, it } from "vitest";
import { GESTURE_MS, describeTarget, isUnrequestedMove } from "../src/stay";
import { matchRoutes } from "../src/routes";

const sites = siteMap();
const LONG_AGO = GESTURE_MS + 1;

describe("routes with query conditions", () => {
  const ig = sites.instagram!.routes;
  it("Instagram's home feed is / with no variant", () => {
    expect(matchRoutes(ig, "/", "")).toContain("home");
    expect(matchRoutes(ig, "/", "?utm_source=x")).toContain("home");
  });
  it("the Following and Favorites feeds are subscriptions, not home", () => {
    for (const v of ["following", "favorites"]) {
      const r = matchRoutes(ig, "/", `?variant=${v}`);
      expect(r).not.toContain("home");
      expect(r).toContain("subscriptions");
    }
  });
  it("any other variant is still the home feed, so it stays hidden", () => {
    expect(matchRoutes(ig, "/", "?variant=home")).toContain("home");
    expect(matchRoutes(ig, "/", "?variant=something_new")).toContain("home");
  });
  it("unless: listed values, or any value with an empty list", () => {
    const r = { a: [{ path: "/x", unless: { q: [] as string[], v: ["no"] } }] };
    expect(matchRoutes(r, "/x", "")).toEqual(["a"]);
    expect(matchRoutes(r, "/x", "?q=1")).toEqual([]);
    expect(matchRoutes(r, "/x", "?v=no")).toEqual([]);
    expect(matchRoutes(r, "/x", "?v=yes")).toEqual(["a"]);
  });
  it("YouTube embeds have their own route, and are not watch or home", () => {
    expect(matchRoutes(sites.youtube!.routes, "/embed/abc", "")).toEqual(["embed"]);
  });
});

describe("stayOnPage: which moves are undone", () => {
  const t = (p: string) => `https://www.twitch.tv${p}`;
  it("a raid to another channel, with no click before it", () => {
    expect(isUnrequestedMove(t("/somechannel"), t("/otherchannel?referrer=raid"), LONG_AGO)).toBe(true);
  });
  it("a clip feed moving to the next clip by itself", () => {
    expect(isUnrequestedMove(t("/a/clip/One-x"), t("/b/clip/Two-y"), LONG_AGO)).toBe(true);
  });
  it("a past video moving to the next one", () => {
    expect(isUnrequestedMove(t("/videos/1"), t("/videos/2"), LONG_AGO)).toBe(true);
  });
  it("not when the user clicked just before", () => {
    expect(isUnrequestedMove(t("/somechannel"), t("/otherchannel"), 300)).toBe(false);
    expect(isUnrequestedMove(t("/somechannel"), t("/otherchannel"), GESTURE_MS - 1)).toBe(false);
  });
  it("not within a channel (its own tabs), or on the same page", () => {
    expect(isUnrequestedMove(t("/somechannel"), t("/somechannel/videos"), LONG_AGO)).toBe(false);
    expect(isUnrequestedMove(t("/somechannel/about"), t("/somechannel"), LONG_AGO)).toBe(false);
    expect(isUnrequestedMove(t("/SomeChannel"), t("/somechannel/"), LONG_AGO)).toBe(false);
    expect(isUnrequestedMove(t("/somechannel"), t("/somechannel?x=1#y"), LONG_AGO)).toBe(false);
  });
  it("not to or from the front page, and never to another site", () => {
    expect(isUnrequestedMove(t("/"), t("/somechannel"), LONG_AGO)).toBe(false);
    expect(isUnrequestedMove(t("/somechannel"), t("/"), LONG_AGO)).toBe(false);
    expect(isUnrequestedMove(t("/somechannel"), "https://kick.com/other", LONG_AGO)).toBe(false);
    expect(isUnrequestedMove("not a url", t("/x"), LONG_AGO)).toBe(false);
  });
  it("names the target by host and path, without the query", () => {
    expect(describeTarget(t("/otherchannel?referrer=raid"))).toBe("twitch.tv/otherchannel");
  });
});
