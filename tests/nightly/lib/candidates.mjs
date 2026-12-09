// Candidate selectors for a rule element whose selectors stopped matching, and the scorer that
// picks one. Pure code: the browser side lives in inpage.mjs and only measures.
//
// Inputs are "descriptors": plain objects describing one DOM node without any page text:
//   { tag, id, classes: [], attrs: { name: value }, childSig: [], ancestors: [{ tag, id, attrs }], rect }
// attrs holds role, data-*, aria-label (logged out only), page-subtype, slot and an href pattern.

/** Same text rules as checkSelector in packages/rules/src/schema.ts, so a candidate can be published. */
const FORBIDDEN = [/[{}<\\]/, /url\(/i, /\/\*/, /@/];
const BROAD = new Set(["*", "html", "body", "main", ":root", "div", "span", "a", "section", "article", "ul", "li", "nav", "header", "footer"]);

export function publishable(selector) {
  if (typeof selector !== "string" || !selector.trim() || selector.length > 300) return false;
  if (FORBIDDEN.some((re) => re.test(selector))) return false;
  if (BROAD.has(selector.trim().toLowerCase())) return false;
  let quote = null;
  const stack = [];
  for (const ch of selector) {
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") stack.push(ch);
    else if (ch === ")" && stack.pop() !== "(") return false;
    else if (ch === "]" && stack.pop() !== "[") return false;
    else if (ch === "," && stack.length === 0) return false;
  }
  return !quote && stack.length === 0;
}

/** Class names, ids and attribute values that a build tool generated. They change on every deploy. */
export function isHashed(token) {
  if (!token) return true;
  if (/^(css|sc|jsx|emotion|styled|svelte|astro)-[A-Za-z0-9_-]+$/i.test(token)) return true;
  if (/^x[a-z0-9]{5,9}$/.test(token) && /\d/.test(token)) return true; // atomic CSS (x1lliihq)
  if (/__[A-Za-z0-9_-]{4,}$/.test(token) && /[0-9]/.test(token.split("__").pop())) return true; // CSS modules
  if (/^_[A-Za-z0-9]{4,8}$/.test(token)) return true; // _a9zs
  if (/^[a-z]{1,3}[0-9][A-Za-z0-9]{2,}$/.test(token) && /[A-Z]/.test(token)) return true;
  const digits = (token.match(/\d/g) ?? []).length;
  if (token.length >= 5 && digits >= 2 && /\d[A-Za-z]|[A-Za-z]\d/.test(token) && !/^[a-z]+(-[a-z]+)*-\d+$/.test(token)) return true;
  if (token.length >= 7 && /[a-z]/.test(token) && /[A-Z]/.test(token) && !/[aeiou]{1}/i.test(token.slice(1, 5))) return true;
  return false;
}

/** The part of a generated name that survives a deploy: "Feed_container__x7Yz2" -> "Feed_container__". */
export function stablePrefix(token) {
  const mod = token.match(/^([A-Za-z][A-Za-z0-9-]*_[A-Za-z0-9-]+__|[A-Za-z][A-Za-z0-9]+__[A-Za-z0-9-]+___?)/);
  if (mod && mod[1].length >= 6) return mod[1];
  const dash = token.match(/^([A-Za-z][A-Za-z-]{4,}[A-Za-z]-)[A-Za-z0-9]*\d/);
  if (dash) return dash[1];
  return null;
}

const ident = (s) => /^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(s);
const q = (v) => `"${String(v).replaceAll('"', "")}"`;

/** Reads the parts of a selector we can reuse: tags, ids, classes, attributes and :has() bodies. */
export function selectorFeatures(selector) {
  const out = { tags: [], ids: [], classes: [], attrs: [], has: [], compounds: [] };
  // Split into compounds at top-level whitespace and > + ~.
  let depth = 0;
  let quote = null;
  let cur = "";
  const compounds = [];
  for (const ch of selector) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (cur.trim()) compounds.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) compounds.push(cur.trim());
  out.compounds = compounds;
  for (const c of compounds) {
    const hasBodies = [];
    const stripped = c.replace(/:(has|not|is|where)\(((?:[^()]|\([^()]*\))*)\)/g, (_, fn, body) => {
      if (fn === "has") hasBodies.push(body.replace(/^\s*>\s*/, "").trim());
      return "";
    });
    out.has.push(...hasBodies);
    const tag = stripped.match(/^[A-Za-z][A-Za-z0-9-]*/);
    if (tag) out.tags.push(tag[0].toLowerCase());
    for (const m of stripped.matchAll(/#([A-Za-z0-9_-]+)/g)) out.ids.push(m[1]);
    for (const m of stripped.matchAll(/\.([A-Za-z0-9_-]+)/g)) out.classes.push(m[1]);
    for (const m of stripped.matchAll(/\[\s*([A-Za-z0-9_:-]+)\s*(?:([*^$|~]?=)\s*("[^"]*"|'[^']*'|[^\]\s]+)\s*(i)?)?\s*\]/g)) {
      const value = m[3] === undefined ? null : m[3].replace(/^["']|["']$/g, "");
      out.attrs.push({ name: m[1].toLowerCase(), op: m[2] ?? null, value });
    }
  }
  return out;
}

/**
 * Turns old selectors into a partial descriptor, used to look for the element when no
 * last-good descriptor was stored.
 */
export function descriptorFromSelectors(selectors) {
  const d = { tag: null, id: null, classes: [], attrs: {}, childSig: [], ancestors: [] };
  for (const s of selectors) {
    const f = selectorFeatures(s);
    const last = selectorFeatures(f.compounds.at(-1) ?? s);
    // Alternatives for another node (a mobile layout, say) would blur the description.
    if (d.tag && last.tags[0] && last.tags[0] !== d.tag) continue;
    d.tag ??= last.tags[0] ?? null;
    d.id ??= last.ids[0] ?? null;
    d.classes.push(...last.classes.filter((c) => !isHashed(c)));
    for (const a of last.attrs) if (a.value !== null && !(a.name in d.attrs)) d.attrs[a.name] = a.value;
    for (const h of f.has) {
      const hf = selectorFeatures(h);
      if (hf.tags[0]) d.childSig.push(hf.tags[0]);
      for (const a of hf.attrs) if (a.value !== null) d.childSig.push(`${hf.tags[0] ?? "*"}[${a.name}=${a.value}]`);
    }
    for (const anc of f.compounds.slice(0, -1)) {
      const af = selectorFeatures(anc);
      d.ancestors.push({ tag: af.tags[0] ?? null, id: af.ids[0] ?? null, attrs: Object.fromEntries(af.attrs.filter((a) => a.value !== null).map((a) => [a.name, a.value])) });
    }
  }
  d.classes = [...new Set(d.classes)];
  d.childSig = [...new Set(d.childSig)];
  return d;
}

/** Plain transformations of the old selectors, before looking at the live page. */
export function fromOldSelectors(selectors) {
  const out = [];
  for (const s of selectors) {
    const f = selectorFeatures(s);
    // Drop ancestor parts one at a time: "#grid shreddit-carousel" -> "shreddit-carousel".
    for (let i = 1; i < f.compounds.length; i++) out.push(f.compounds.slice(i).join(" "));
    // Remove hashed classes, keep stable prefixes as substring matches.
    const cleaned = s.replace(/\.([A-Za-z0-9_-]+)/g, (m, cls) => {
      if (!isHashed(cls)) return m;
      const p = stablePrefix(cls);
      return p ? `[class*=${q(p)}]` : "";
    });
    if (cleaned !== s && cleaned.trim()) out.push(cleaned.trim());
    // Loosen exact attribute values to their stable prefix.
    for (const a of f.attrs) {
      if (a.op !== "=" || !a.value) continue;
      const stem = a.value.match(/^[A-Za-z]+(?:[-_][A-Za-z]+)*/)?.[0];
      if (stem && stem.length >= 4 && stem !== a.value) out.push(s.replace(/\[\s*[^\]]*\]/, (m) => (m.includes(a.name) ? `[${a.name}^=${q(stem)}]` : m)));
    }
    // A custom element on its own.
    for (const t of f.tags) if (t.includes("-")) out.push(t);
    for (const h of f.has) if (f.tags[0]) out.push(`${f.tags.at(-1)}:has(${h})`);
  }
  return [...new Set(out.map((s) => s.trim()).filter(publishable))];
}

const STABLE_ATTRS = ["data-testid", "data-test-id", "data-e2e", "data-a-target", "data-test-selector", "data-view-name", "data-component", "page-subtype", "role", "aria-label", "slot", "data-timeline-id", "componentkey"];

/** Simple compound selectors that describe one node. */
function nodeCompounds(d, { allowAria }) {
  const tag = d.tag && d.tag !== "div" && d.tag !== "span" ? d.tag : null;
  const out = [];
  if (tag && tag.includes("-")) out.push(tag);
  if (d.id && !isHashed(d.id) && ident(d.id) && !/\d{3,}/.test(d.id)) out.push(`${tag ?? ""}#${d.id}`);
  for (const name of [...STABLE_ATTRS, ...Object.keys(d.attrs ?? {}).filter((n) => n.startsWith("data-"))]) {
    const v = d.attrs?.[name];
    if (v === undefined || v === null || v === "<id>") continue;
    if (name === "aria-label" && !allowAria) continue;
    if (name.startsWith("data-") && !STABLE_ATTRS.includes(name) && (isHashed(v) || v.length > 40)) continue;
    if (v === "") out.push(`${tag ?? d.tag ?? ""}[${name}]`);
    else if (!isHashed(v)) out.push(`${tag ?? d.tag ?? ""}[${name}=${q(v)}]`);
    else {
      const p = stablePrefix(v);
      if (p) out.push(`${tag ?? d.tag ?? ""}[${name}^=${q(p)}]`);
    }
  }
  if (d.attrs?.href && d.tag === "a") {
    const first = d.attrs.href.split("/").filter(Boolean)[0];
    if (first && first !== "<id>") out.push(`a[href^=${q(`/${first}`)}]`);
  }
  for (const c of d.classes ?? []) {
    if (!isHashed(c) && ident(c) && c.length >= 4) out.push(`${tag ?? d.tag ?? ""}.${c}`);
    else {
      const p = stablePrefix(c);
      if (p) out.push(`${tag ?? d.tag ?? ""}[class*=${q(p)}]`);
    }
  }
  return [...new Set(out)].filter(Boolean);
}

/** Candidate selectors for one live node, built from its descriptor. */
export function fromDescriptor(d, { allowAria = true } = {}) {
  const own = nodeCompounds(d, { allowAria });
  const out = [...own];
  // :has() of a known child.
  const kids = (d.childSig ?? []).filter((k) => /^[a-z][a-z0-9]*-[a-z0-9-]+$/.test(k) || /\[(data-testid|data-e2e|role)=/.test(k)).slice(0, 4);
  const base = own.length ? own : d.tag && d.tag !== "div" ? [d.tag] : ["div"];
  for (const b of base.slice(0, 4)) {
    for (const k of kids) {
      const child = k.includes("[") ? k.replace(/^\*/, "").replace(/\[([a-z-]+)=([^\]]+)\]/, (_, n, v) => `[${n}=${q(v)}]`) : k;
      out.push(`${b}:has(${child})`);
    }
  }
  // Anchor on the nearest ancestor with a stable attribute.
  for (const a of (d.ancestors ?? []).slice(0, 3)) {
    const anchors = nodeCompounds({ ...a, classes: a.classes ?? [] }, { allowAria });
    if (!anchors.length) continue;
    for (const b of own.slice(0, 3)) out.push(`${anchors[0]} ${b}`);
    if (!own.length && d.tag && d.tag !== "div") out.push(`${anchors[0]} > ${d.tag}`);
    break;
  }
  return [...new Set(out)].filter(publishable);
}

/** Similarity of two descriptors, 0..1. Mirrors the in-page version in inpage.mjs. */
export function similarity(a, b) {
  if (!a || !b) return 0;
  let score = 0;
  let total = 0;
  const add = (w, hit) => {
    total += w;
    score += w * Number(hit);
  };
  if (a.tag) {
    // A renamed custom element often keeps its prefix: shreddit-feed -> shreddit-feed-v2.
    const prefix = (t) => (t && t.includes("-") ? t.split("-")[0] : null);
    const custom = a.tag.includes("-") && b.tag?.includes("-");
    const grown = custom && (b.tag.startsWith(`${a.tag}-`) || a.tag.startsWith(`${b.tag}-`));
    const near = a.tag !== b.tag && prefix(a.tag) && prefix(a.tag) === prefix(b.tag);
    add(3, a.tag === b.tag ? 1 : grown ? 0.8 : near ? 0.3 : 0);
  }
  if (a.id && !isHashed(a.id)) add(3, a.id === b.id);
  for (const [k, v] of Object.entries(a.attrs ?? {})) {
    if (k === "href") add(1, b.attrs?.href?.split("/")[1] === v.split("/")[1]);
    else add(isHashed(v) ? 0.5 : 2, b.attrs?.[k] === v);
  }
  const ac = (a.classes ?? []).filter((c) => !isHashed(c));
  if (ac.length) add(2, ac.filter((c) => (b.classes ?? []).includes(c)).length / ac.length >= 0.5);
  const as = new Set(a.childSig ?? []);
  if (as.size) {
    const inter = (b.childSig ?? []).filter((k) => as.has(k)).length;
    add(3, inter / as.size >= 0.4);
  }
  const anc = (a.ancestors ?? [])[0];
  if (anc) add(1, !!(b.ancestors ?? []).slice(0, 3).find((x) => x.tag === anc.tag && (!anc.id || anc.id === x.id)));
  if (a.rect && b.rect) add(2, iou(a.rect, b.rect) >= 0.3);
  return total ? score / total : 0;
}

export function iou(r1, r2) {
  const x = Math.max(0, Math.min(r1.x + r1.w, r2.x + r2.w) - Math.max(r1.x, r2.x));
  const y = Math.max(0, Math.min(r1.y + r1.h, r2.y + r2.h) - Math.max(r1.y, r2.y));
  const inter = x * y;
  const union = r1.w * r1.h + r2.w * r2.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Scores measured candidates. Each measurement is
 *   { selector, count, hitsTarget, targetSimilarity, broad, protectedHit, rect }
 * Rejected candidates get score -1 and a reason. The best accepted candidate is returned.
 */
export function scoreCandidates(measured, { oldRect = null, minSimilarity = 0.5, oldAttrNames = [] } = {}) {
  const scored = measured.map((m) => {
    const reject = (reason) => ({ ...m, score: -1, reason });
    if (m.error) return reject(`invalid: ${m.error}`);
    if (!publishable(m.selector)) return reject("not publishable");
    if (!m.count) return reject("matches nothing");
    if (m.protectedHit) return reject(`would hide protected: ${m.protectedHit}`);
    if (m.broad) return reject("too broad");
    if (m.count > 40) return reject(`matches ${m.count} nodes`);
    if (!m.hitsTarget) return reject("misses the element");
    if ((m.targetSimilarity ?? 0) < minSimilarity) return reject(`low similarity ${m.targetSimilarity?.toFixed(2)}`);
    let score = 50 * m.targetSimilarity + 20;
    score += m.count === 1 ? 15 : m.count <= 3 ? 10 : m.count <= 10 ? 4 : 0;
    if (oldRect && m.rect) score += 15 * iou(oldRect, m.rect);
    if (/\[(data-testid|data-e2e|data-a-target|page-subtype|role|aria-label)/.test(m.selector)) score += 5;
    if (/^[a-z]+-[a-z-]+/.test(m.selector)) score += 4;
    if (m.selector.includes("[class*=")) score -= 4;
    // Keep keying on what the old selector keyed on (page-subtype, data-testid, ...).
    if (oldAttrNames.some((n) => n !== "class" && m.selector.includes(`[${n}`))) score += 6;
    // Landmark roles are on every page of a site.
    if (/\[role="(main|list|listitem|region|presentation|none|group|feed|navigation|complementary)"\]/.test(m.selector) && !/\[(?!role)[a-z-]+[*^$]?=/.test(m.selector)) score -= 6;
    score -= m.selector.length / 40;
    return { ...m, score: Math.round(score * 10) / 10, reason: "ok" };
  });
  scored.sort((a, b) => b.score - a.score);
  return { best: scored.find((s) => s.score >= 0) ?? null, scored };
}
