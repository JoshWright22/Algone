import { SITES } from "@algone/rules";
import { describe, expect, it } from "vitest";
import { decideFrame, decideUrl, MODES, type PcMode } from "../../packages/core/src/index";

/**
 * Leaks found by the real-browser attacks (tests/adversarial/attacks.mjs) and by reading what the
 * browser actually loads, pinned here so they stay closed. Each row failed before its fix.
 */
const frame = (mode: PcMode, url: string) => (decideFrame(url, { mode }, MODES, SITES).block ? "block" : "allow");
const page = (mode: PcMode, url: string) => (decideUrl(url, { mode }, MODES).block ? "block" : "allow");

describe("self-hosted front ends no list names (attacks.mjs: invidious.adminforge.de/feed/popular loaded in Money)", () => {
  const unlisted = [
    "https://invidious.adminforge.de/feed/popular",
    "https://invidious-us.example.org/feed/trending",
    "https://piped.example.net/trending",
    "https://redlib.privacydev.net/r/all",
    "https://libreddit.example.com/r/popular",
    "https://nitter.example.com/",
    "https://proxitok.example.com/trending",
    "https://safetwitch.example.org/",
    "https://yt.invidious2.example.com/",
  ];
  it.each(unlisted)("money refuses %s", (url) => expect(page("money", url)).toBe("block"));
  it.each(unlisted)("draw refuses %s as a frame too", (url) => expect(frame("draw", url)).toBe("block"));
  it.each(unlisted)("fun allows %s", (url) => expect(page("fun", url)).toBe("allow"));
  // Names that only start with the same letters are not front ends.
  it.each([
    "https://pipedream.com/docs",
    "https://www.pipedrive.com/",
    "https://invidiousness.example.com/",
    "https://docs.github.com/en/actions",
  ])("money keeps %s", (url) => expect(page("money", url)).toBe("allow"));
  it("a task can still allow one front end", () => {
    expect(decideUrl("https://nitter.example.com/x", { mode: "money", allow: ["nitter.example.com"] }, MODES).block).toBe(false);
  });
});

describe("Discord Activities (games, Watch Together) run in discordsays.com frames inside discord.com", () => {
  const activity = "https://880218394199220334.discordsays.com/.proxy/";
  it.each(["draw", "money"] as const)("%s refuses the activity frame", (mode) => {
    expect(frame(mode, activity)).toBe("block");
    expect(page(mode, activity)).toBe("block");
  });
  it("fun lets it load", () => {
    expect(frame("fun", activity)).toBe("allow");
  });
  it.each(["draw", "money"] as const)("%s keeps Discord itself", (mode) => {
    expect(page(mode, "https://discord.com/channels/@me")).toBe("allow");
  });
});

describe("Google's captcha page (attacks.mjs: Draw sent Google Images to the blocked page via /sorry/index)", () => {
  const sorry = "https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Dhands";
  it.each(["draw", "money"] as const)("%s lets the captcha be solved", (mode) => expect(page(mode, sorry)).toBe("allow"));
  it("draw still refuses the Google home page", () => expect(page("draw", "https://www.google.com/")).toBe("block"));
});

describe("proxies of feed sites (reviewer: www-youtube-com.translate.goog/ showed the YouTube feed in Money, since Algone's hiding never runs on the proxy host)", () => {
  it.each([
    ["money", "https://www-youtube-com.translate.goog/?_x_tr_sl=auto&_x_tr_tl=en"],
    ["money", "https://www-youtube-com.translate.goog/watch?v=jNQXAC9IVRw&_x_tr_sl=auto"],
    ["money", "https://www-reddit-com.translate.goog/r/IAmA/comments/z1c9z/x/?_x_tr_sl=auto"],
    ["money", "https://web.archive.org/web/2024/https://www.youtube.com/"],
    ["money", "https://web.archive.org/web/2024/https://github.com/trending"],
    ["draw", "https://www-pinterest-com.translate.goog/search/pins/?q=hands&_x_tr_sl=auto"],
  ] as const)("%s refuses %s", (mode, url) => expect(page(mode, url)).toBe("block"));
  it.each([
    ["money", "https://docs-python-org.translate.goog/3/?_x_tr_sl=auto"],
    ["money", "https://web.archive.org/web/2024/https://docs.python.org/3/"],
    ["draw", "https://line--of--action-com.translate.goog/?_x_tr_sl=auto"],
    ["fun", "https://www-youtube-com.translate.goog/?_x_tr_sl=auto"],
  ] as const)("%s keeps %s", (mode, url) => expect(page(mode, url)).toBe("allow"));
  it.each([
    ["money", "https://www.youtube.com/"],
    ["money", "https://www.reddit.com/r/IAmA/comments/z1c9z/x/"],
  ] as const)("%s still allows the site itself: %s", (mode, url) => expect(page(mode, url)).toBe("allow"));
});
