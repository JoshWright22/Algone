// Finds a replacement selector for one rule element on one page, with plain code.
import { descriptorFromSelectors, fromDescriptor, fromOldSelectors, scoreCandidates, selectorFeatures } from "./candidates.mjs";
import { MARK } from "./inpage.mjs";

/**
 * session: an open browser session already showing the probe page (see browser.mjs).
 * element: the rule element whose selectors stopped matching.
 * lastGood: descriptors of the element from the last passing run, or null.
 * protectedHere: protected selectors on this page.
 * otherPages: [{ url, selectors, keep }] for the site's other protected pages; candidates must not
 *   contain any protected element there either. With keep (subscriptions and search pages) they
 *   must not match the page's main content at all. Opening them navigates the session away.
 */
export async function findRepair(session, { element, lastGood = null, protectedHere = [], otherPages = [], allowAria = true, limit = 5 }) {
  const ref = lastGood?.[0] ?? descriptorFromSelectors(element.selectors);
  const oldAttrNames = [...new Set(element.selectors.flatMap((s) => selectorFeatures(s).attrs.map((a) => a.name)))];
  // Without a last-good record there is less to go on, so ask for a closer match.
  const opts = { oldRect: lastGood?.[0]?.rect ?? null, oldAttrNames, minSimilarity: lastGood?.length ? 0.5 : 0.6 };
  const targets = await session.run("findSimilar", { ref, limit, allowAria, mark: MARK });
  const old = new Set(element.selectors);
  const pool = new Set(fromOldSelectors(element.selectors));
  for (const t of targets) for (const c of fromDescriptor(t.desc, { allowAria })) pool.add(c);
  const candidates = [...pool].filter((c) => !old.has(c)).slice(0, 400);
  if (!candidates.length || !targets.length) {
    return { best: null, reason: targets.length ? "no candidates" : "nothing like the element on the page", targets, scored: [] };
  }
  const sims = new Map(targets.map((t) => [t.i, t.sim]));
  const measured = (await session.run("measureCandidates", { candidates, protectedSelectors: protectedHere, mark: MARK }))
    .map((m) => ({ ...m, targetSimilarity: m.target === null ? 0 : sims.get(m.target) ?? 0 }));
  await session.run("clearMarks", { mark: MARK });
  let { scored } = scoreCandidates(measured, opts);
  // The few best go on to the other protected pages.
  const finalists = scored.filter((s) => s.score >= 0).slice(0, 8);
  for (const page of otherPages) {
    if (!finalists.length) break;
    const opened = await session.open(page.url);
    if (opened.error) continue;
    const there = await session.run("measureCandidates", { candidates: finalists.map((f) => f.selector), protectedSelectors: page.selectors, mark: MARK });
    for (const m of there) {
      const f = finalists.find((x) => x.selector === m.selector);
      if (m.protectedHit) {
        f.protectedHit = `${m.protectedHit} on ${new URL(page.url).pathname}`;
      } else if (page.keep && m.bigHit) {
        // Subscriptions and search pages must keep their main content.
        f.protectedHit = `main content on ${new URL(page.url).pathname}`;
      } else if (m.broad) {
        f.broad = true;
      }
    }
  }
  // Only finalists were checked on the other pages, so nothing else may win.
  const rest = scored.filter((s) => !finalists.includes(s)).map(({ score, reason, ...m }) => ({ ...m, protectedHit: m.protectedHit ?? (otherPages.length ? "not checked on other pages" : null) }));
  ({ scored } = scoreCandidates([...finalists.map(({ score, reason, ...m }) => m), ...rest], opts));
  const best = scored.find((s) => s.score >= 0) ?? null;
  return { best, reason: best ? "ok" : scored[0]?.reason ?? "no candidate passed", targets, scored };
}

/** Protected selectors grouped by page, for one site. */
export function protectedPages(site) {
  const pages = new Map();
  for (const p of site.protected ?? []) {
    if (!pages.has(p.path)) pages.set(p.path, []);
    pages.get(p.path).push(p.selector);
  }
  return pages;
}
