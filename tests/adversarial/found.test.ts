import { SITES } from "@algone/rules";
import { describe, expect, it } from "vitest";
import { decideFrame, decideUrl, MODES, type PcMode } from "../../packages/core/src/index";

/**
 * Leaks found by the real-browser attacks (tests/adversarial/attacks.mjs) and by reading what the
 * browser actually loads, pinned here so they stay closed. Each row failed before its fix.
 */
const frame = (mode: PcMode, url: string) => (decideFrame(url, { mode }, MODES, SITES).block ? "block" : "allow");
const page = (mode: PcMode, url: string) => (decideUrl(url, { mode }, MODES).block ? "block" : "allow");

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
