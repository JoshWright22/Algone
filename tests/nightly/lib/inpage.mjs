// Code that runs inside the page. Each function is sent as source text with its helpers, so it
// must not use anything from this module's scope except the helpers listed in HELPERS.
// Nothing here reads page text: descriptors hold tag names, attribute names and stable values.
import { iou, isHashed, similarity } from "./candidates.mjs";

const MARK = "data-algone-nightly-target";

function describeNode(el, allowAria) {
  const mask = (v) => {
    if (v === null || v === undefined) return null;
    v = String(v);
    if (v.length > 60 || (v.match(/\d/g) ?? []).length >= 4) return "<id>";
    return v;
  };
  const KEEP_DATA = ["data-testid", "data-test-id", "data-e2e", "data-a-target", "data-test-selector", "data-view-name", "data-component", "data-timeline-id"];
  const attrsOf = (node, full) => {
    const attrs = {};
    for (const n of node.getAttributeNames()) {
      if (n === "class" || n === "id" || n === "style" || n.startsWith("data-algone")) continue;
      if (n === "aria-label") {
        if (allowAria && full) attrs[n] = mask(node.getAttribute(n));
      } else if (n === "href") {
        const h = node.getAttribute("href");
        if (full && h && h.startsWith("/")) {
          const segs = h.split("?")[0].split("/").filter(Boolean).slice(0, allowAria ? 2 : 1);
          attrs.href = `/${segs.map((s) => ((s.match(/\d/g) ?? []).length >= 4 || s.length > 40 ? "<id>" : s)).join("/")}`;
        }
      } else if (n === "role" || n === "page-subtype" || n === "slot" || n === "componentkey" || KEEP_DATA.includes(n)) {
        attrs[n] = mask(node.getAttribute(n));
      } else if (n.startsWith("data-") && full) {
        // Other data-* values can hold account data when signed in: keep only the name then.
        attrs[n] = allowAria ? mask(node.getAttribute(n)) : null;
      }
    }
    return attrs;
  };
  const sig = new Set();
  const queue = [...el.children].map((c) => [c, 1]);
  let seen = 0;
  while (queue.length && seen < 400) {
    const [c, d] = queue.shift();
    seen++;
    const t = c.tagName.toLowerCase();
    if (t.includes("-")) sig.add(t);
    for (const n of ["data-testid", "data-e2e", "role"]) {
      const v = c.getAttribute(n);
      if (v && v.length <= 40 && !/\d{4}/.test(v)) sig.add(`${t}[${n}=${v}]`);
    }
    if (d < 4) for (const k of c.children) queue.push([k, d + 1]);
  }
  const ancestors = [];
  for (let p = el.parentElement; p && p !== document.body && ancestors.length < 4; p = p.parentElement) {
    ancestors.push({ tag: p.tagName.toLowerCase(), id: mask(p.id || null), classes: [...p.classList].slice(0, 8), attrs: attrsOf(p, false) });
  }
  const r = el.getBoundingClientRect();
  const rect = r.width * r.height > 0 ? { x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) } : null;
  return {
    tag: el.tagName.toLowerCase(),
    id: allowAria ? mask(el.id || null) : null,
    classes: [...el.classList].slice(0, 12),
    attrs: attrsOf(el, true),
    childSig: [...sig].slice(0, 40),
    ancestors,
    rect,
  };
}

/** Descriptors of the first few nodes each element's selectors match. */
function describeElements({ elements, allowAria }) {
  const out = {};
  for (const [id, selectors] of Object.entries(elements)) {
    const nodes = [];
    for (const s of selectors) {
      try {
        for (const n of document.querySelectorAll(s)) if (!nodes.includes(n) && nodes.length < 3) nodes.push(n);
      } catch {}
    }
    out[id] = nodes.map((n) => describeNode(n, allowAria));
  }
  return out;
}

function anyMatch({ selectors }) {
  return selectors.some((s) => {
    try {
      return !!document.querySelector(s);
    } catch {
      return false;
    }
  });
}

/** Marks the nodes most like the reference descriptor, and returns their descriptors. */
function findSimilar({ ref, limit, allowAria, mark }) {
  for (const n of document.querySelectorAll(`[${mark}]`)) n.removeAttribute(mark);
  const skip = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "LINK", "META", "TEMPLATE", "svg", "path", "g", "BR"]);
  const light = { ...ref, childSig: [], ancestors: [] };
  const all = [...document.body.getElementsByTagName("*")].filter((n) => !skip.has(n.tagName)).slice(0, 20000);
  const quick = all.map((n) => {
    const r = n.getBoundingClientRect();
    const d = {
      tag: n.tagName.toLowerCase(),
      id: n.id || null,
      classes: [...n.classList],
      attrs: Object.fromEntries(n.getAttributeNames().filter((a) => a !== "class" && a !== "id").map((a) => [a, n.getAttribute(a)])),
      rect: r.width * r.height > 0 ? { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height } : null,
    };
    return [n, H.similarity(light, d)];
  });
  quick.sort((a, b) => b[1] - a[1]);
  const full = quick.slice(0, 40).filter(([, s]) => s > 0).map(([n]) => {
    const d = describeNode(n, allowAria);
    return [n, d, H.similarity(ref, d)];
  });
  full.sort((a, b) => b[2] - a[2]);
  return full.slice(0, limit).map(([n, d, s], i) => {
    n.setAttribute(mark, String(i));
    return { i, sim: Math.round(s * 100) / 100, desc: d };
  });
}

/** Measures each candidate: match count, whether it hits a marked node, breadth, protected overlap. */
function measureCandidates({ candidates, protectedSelectors, mark }) {
  const total = document.getElementsByTagName("*").length;
  const prot = protectedSelectors.map((p) => {
    try {
      return [p, [...document.querySelectorAll(p)]];
    } catch {
      return [p, []];
    }
  });
  return candidates.map((selector) => {
    let list;
    try {
      list = [...document.querySelectorAll(selector)];
    } catch (e) {
      return { selector, error: String(e).slice(0, 80), count: 0 };
    }
    const target = list.find((n) => n.hasAttribute(mark));
    const broad = list.some((n) => n === document.documentElement || n === document.body || n.getElementsByTagName("*").length > 0.6 * total);
    let protectedHit = null;
    for (const [p, nodes] of prot) {
      if (nodes.some((x) => list.some((m) => m === x || m.contains(x)))) {
        protectedHit = p;
        break;
      }
    }
    const r = (target ?? list[0])?.getBoundingClientRect();
    const view = innerWidth * innerHeight;
    const bigHit = list.some((n) => {
      const b = n.getBoundingClientRect();
      return b.width * Math.min(b.height, innerHeight) >= 0.2 * view;
    });
    return {
      bigHit,
      selector,
      count: list.length,
      hitsTarget: !!target,
      target: target ? Number(target.getAttribute(mark)) : null,
      broad,
      protectedHit,
      rect: r && r.width * r.height > 0 ? { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height } : null,
    };
  });
}

/** One page's facts for a check: wall, did Algone run, and the state of each selector list. */
function pageFacts({ walls, expect, protect }) {
  const state = (list) => {
    let els = [];
    for (const s of list) {
      try {
        els.push(...document.querySelectorAll(s));
      } catch {}
    }
    if (!els.length) return "missing";
    return els.some((e) => e.getClientRects().length > 0 && e.getBoundingClientRect().right > 0) ? "visible" : "hidden";
  };
  const wall = walls.some((s) => {
    try {
      return !!document.querySelector(s);
    } catch {
      return false;
    }
  });
  return {
    wall,
    ran: document.documentElement.hasAttribute("data-algone-show"),
    expect: Object.fromEntries(Object.entries(expect).map(([id, list]) => [id, state(list)])),
    protect: Object.fromEntries(protect.map((s) => [s, state([s])])),
  };
}

function clearMarks({ mark }) {
  for (const n of document.querySelectorAll(`[${mark}]`)) n.removeAttribute(mark);
  return true;
}

const HELPERS = [isHashed, iou, similarity, describeNode];
const ENTRY = { describeElements, anyMatch, findSimilar, measureCandidates, pageFacts, clearMarks };

/** Source text that defines the helpers and calls one entry point with `arg`. */
export function script(name, argExpr) {
  const fn = ENTRY[name];
  if (!fn) throw new Error(`no in-page function ${name}`);
  // Calls go through H: a test runner may rewrite imported names inside function bodies.
  return `${HELPERS.map((h) => h.toString()).join("\n")}\nconst H = { similarity, isHashed, iou };\nreturn (${fn.toString()})(${argExpr});`;
}

export { MARK };
