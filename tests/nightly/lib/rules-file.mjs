// Reads and edits packages/rules/sites/<site>.json. Files are written the way they are stored:
// JSON with two-space indent and a final newline.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export const ruleFile = (siteId) => `packages/rules/sites/${siteId}.json`;
export const readRule = (siteId) => JSON.parse(readFileSync(ruleFile(siteId), "utf8"));
export const writeRule = (site) => writeFileSync(ruleFile(site.id), `${JSON.stringify(site, null, 2)}\n`);

/** Adds `selector` right after the element's existing selectors. Returns false if already there. */
export function addSelector(siteId, elementId, selector) {
  const site = readRule(siteId);
  const el = site.elements.find((e) => e.id === elementId);
  if (!el || el.selectors.includes(selector)) return false;
  el.selectors.push(selector);
  writeRule(site);
  return true;
}

/** Records the check that actually ran. Never raises a method beyond what the nightly ran. */
export function markVerified(siteId, { signedIn, date = new Date() }) {
  const site = readRule(siteId);
  const day = date.toISOString().slice(0, 10);
  site.verified = {
    date: day,
    method: signedIn ? "live-logged-in" : "live-logged-out",
    notes: `Selector repaired by the nightly check on ${day}; old selectors kept.`,
  };
  writeRule(site);
}

/** Puts a rule file back to its committed state. */
export function revertRule(siteId) {
  execFileSync("git", ["checkout", "--", ruleFile(siteId)], { stdio: "ignore" });
}

/** Files under the repo that differ from HEAD (tracked and untracked). */
export function changedFiles() {
  const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"]).toString();
  return out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, "").split(" -> ").pop());
}
