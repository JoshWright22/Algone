import { SITES } from "@algone/rules";
import { describe, expect, it } from "vitest";
import {
  blockedPageUrl, isStrict, MODES, pcModeLine, pcRulesChanged, pcStateFrom, samePcState, searchPageFor, strictRefusal,
  type PcState,
} from "../src/index";

const money: PcState = { mode: "money", since: "2026-12-08T10:00:00Z", source: "host" };

describe("what the extension does with PC modes", () => {
  it("knows strict modes", () => {
    expect(isStrict({ mode: "money" }, MODES)).toBe(true);
    expect(isStrict({ mode: "draw" }, MODES)).toBe(true);
    expect(isStrict({ mode: "fun" }, MODES)).toBe(false);
    expect(isStrict(null, MODES)).toBe(false);
  });

  it("refuses loosening in strict modes only", () => {
    expect(strictRefusal({ mode: "money" }, MODES)).toBe("Money mode is on. Switch modes to change this.");
    expect(strictRefusal({ mode: "draw" }, MODES)).toBe("Draw mode is on. Switch modes to change this.");
    expect(strictRefusal({ mode: "fun" }, MODES)).toBeNull();
    expect(strictRefusal(undefined, MODES)).toBeNull();
  });

  it("names where the mode came from", () => {
    expect(pcModeLine(money, MODES)).toBe("Mode: Money (from your PC)");
    expect(pcModeLine({ mode: "fun", since: "", source: "profile" }, MODES)).toBe("Mode: Fun (from this profile)");
  });

  it("turns host replies into state, falling back to the profile", () => {
    expect(pcStateFrom({ mode: "money", since: "x", task: "Invoice" }, "fun")).toEqual({
      mode: "money", since: "x", task: "Invoice", source: "host",
    });
    expect(pcStateFrom(undefined, "draw")).toEqual({ mode: "draw", since: "", source: "profile" });
    expect(pcStateFrom({ mode: "nope" }, "money")).toEqual({ mode: "money", since: "", source: "profile" });
    // The host answers "fun" with an error when the mode file is missing: that is a failure, not a mode.
    expect(pcStateFrom({ mode: "fun", since: "", error: "no file" }, "money").source).toBe("profile");
    expect(pcStateFrom({ mode: "fun", since: "", error: "no file" }, "money").mode).toBe("money");
  });

  it("compares states", () => {
    expect(samePcState(money, { ...money })).toBe(true);
    expect(samePcState(money, { ...money, task: "x" })).toBe(false);
    expect(samePcState(money, { ...money, since: "later" })).toBe(false);
    expect(samePcState(null, null)).toBe(true);
    expect(samePcState(money, null)).toBe(false);
    expect(pcRulesChanged(money, { ...money, since: "later", task: "x" })).toBe(false);
    expect(pcRulesChanged(money, { ...money, mode: "fun" })).toBe(true);
    expect(pcRulesChanged(money, { ...money, allow: ["twitch.tv"] })).toBe(true);
    expect(pcRulesChanged(null, money)).toBe(true);
  });

  it("builds the blocked page address", () => {
    expect(blockedPageUrl("moz-extension://id/blocked.html", "https://www.twitch.tv/?a=1&b=2")).toBe(
      "moz-extension://id/blocked.html?url=https%3A%2F%2Fwww.twitch.tv%2F%3Fa%3D1%26b%3D2",
    );
  });

  it("offers a site's search when the mode lets search load", () => {
    expect(searchPageFor("https://www.youtube.com/shorts/abc", money, MODES, SITES)).toEqual({
      name: "YouTube", base: "https://www.youtube.com/results?search_query=",
    });
    expect(searchPageFor("https://www.reddit.com/r/popular/", money, MODES, SITES)?.base).toBe(
      "https://www.reddit.com/search/?q=",
    );
    expect(searchPageFor("https://youtube.com/", money, MODES, SITES)?.name).toBe("YouTube");
    // Twitch is blocked whole in Money mode, so its search would be blocked too.
    expect(searchPageFor("https://www.twitch.tv/", money, MODES, SITES)).toBeNull();
    // Draw blocks YouTube and Reddit entirely.
    expect(searchPageFor("https://www.youtube.com/", { mode: "draw" }, MODES, SITES)).toBeNull();
    expect(searchPageFor("https://www.netflix.com/", money, MODES, SITES)).toBeNull();
    expect(searchPageFor("not a url", money, MODES, SITES)).toBeNull();
    expect(searchPageFor("javascript:alert(1)", money, MODES, SITES)).toBeNull();
  });
});
