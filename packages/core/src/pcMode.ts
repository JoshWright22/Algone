import { MODES_JSON, SITES, type SiteRule } from "@algone/rules";
import { defaultSite } from "./defaults";
import type { Runtime, Settings } from "./types";

/**
 * PC modes: one workspace per goal. The PC's mode switch writes the current mode
 * to a file; a native messaging host hands it to Algone, which then blocks pages the mode has
 * no use for and keeps every feed off. Personal builds only.
 */
export const PC_MODES = ["draw", "money", "fun"] as const;
export type PcMode = (typeof PC_MODES)[number];

export interface PathRules {
  default: "allow" | "block";
  allow?: string[];
  block?: string[];
}

export interface ModeConfig {
  label: string;
  /** Strict modes force every feed off and refuse loosening until the mode changes. */
  strict: boolean;
  /** What happens to a host no list names. */
  default: "allow" | "block";
  allow: string[];
  block: string[];
  /**
   * Words naming self-hosted front-end software (invidious, nitter). A host with a label that is the
   * word, or the word followed by a digit or "-", is blocked like a `block` host: instances come and
   * go faster than any list.
   */
  blockLabels?: string[];
  /** Per host pattern; the longest matching pattern decides that host's pages. */
  paths: Record<string, PathRules>;
}

export interface ModesFile {
  modes: Record<PcMode, ModeConfig>;
}

/** The current mode as the host (or the profile's fallback) reports it. */
export interface PcState {
  mode: PcMode;
  since: string;
  /** "host" when the native host answered; "profile" when the build's own fallback is used. */
  source: "host" | "profile";
  /** The current task, when the PC's task picker set one. */
  task?: string;
  /** Extra "host" or "host/path-pattern" entries a task needs, added on top of the mode. */
  allow?: string[];
  block?: string[];
}

export type Decision =
  | { block: false }
  | { block: true; reason: string; host: string };

export const isPcMode = (v: unknown): v is PcMode => typeof v === "string" && (PC_MODES as readonly string[]).includes(v);

/** True when `host` is `pattern` or one of its subdomains. */
export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  const p = pattern.toLowerCase();
  return h === p || h.endsWith(`.${p}`);
}

const segments = (path: string): string[] => path.split("/").filter(Boolean);

/** `*` matches one segment, `**` matches the rest (including nothing). "/" matches only the root. */
export function pathMatches(path: string, pattern: string): boolean {
  const ps = segments(pattern);
  const xs = segments(path);
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    if (p === "**") return true;
    const x = xs[i];
    if (x === undefined) return false;
    if (p === "*") continue;
    if (p.includes("*")) {
      const re = new RegExp(`^${p.split("*").map(escapeRe).join("[^/]*")}$`, "i");
      if (!re.test(x)) return false;
    } else if (p.toLowerCase() !== x.toLowerCase()) {
      return false;
    }
  }
  return xs.length === ps.length;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "path" or "path?key=glob&key2=glob": the path must match and, when given, each query key must
 * be present with a value matching its glob (case-sensitive; YouTube list ids are).
 */
export function pageMatches(path: string, params: URLSearchParams, pattern: string): boolean {
  const q = pattern.indexOf("?");
  if (q < 0) return pathMatches(path, pattern);
  if (!pathMatches(path, pattern.slice(0, q))) return false;
  for (const [key, glob] of new URLSearchParams(pattern.slice(q + 1))) {
    const v = params.get(key);
    if (v === null || !new RegExp(`^${glob.split("*").map(escapeRe).join(".*")}$`).test(v)) return false;
  }
  return true;
}

const TRANSLATE_PROXY = ".translate.goog";

/**
 * The page a wrapper really shows, or null: view-source:, Reader View, Wayback snapshots and
 * Google Translate proxies (www-example-com.translate.goog; "--" stands for a real "-").
 */
export function unwrapUrl(u: URL): URL | null {
  try {
    if (u.protocol === "view-source:") return new URL(u.pathname + u.search + u.hash);
    if (u.protocol === "about:" && u.pathname === "reader") {
      const inner = u.searchParams.get("url");
      return inner ? new URL(inner) : null;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (host === "web.archive.org") {
      const m = /^\/web\/[^/]*\/(.+)$/.exec(u.pathname);
      if (!m) return null;
      const rest = m[1]! + u.search;
      return new URL(/^https?:\/\//i.test(rest) ? rest : `https://${rest.replace(/^https?:\/*/i, "")}`);
    }
    if (host.endsWith(TRANSLATE_PROXY)) {
      const label = host.slice(0, -TRANSLATE_PROXY.length);
      const inner = new URL(u.href);
      inner.hostname = label.replace(/--/g, "\u0000").replace(/-/g, ".").replace(/\u0000/g, "-");
      for (const k of [...inner.searchParams.keys()]) if (k.startsWith("_x_tr_")) inner.searchParams.delete(k);
      return inner;
    }
  } catch {
    return null;
  }
  return null;
}

/** Percent-decodes the path so /%64iscovery matches /discovery; a malformed escape keeps the raw path. */
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Splits "host" or "host/path/pattern". */
function splitEntry(entry: string): { host: string; path: string | null } {
  const i = entry.indexOf("/");
  return i < 0 ? { host: entry, path: null } : { host: entry.slice(0, i), path: entry.slice(i) };
}

function entryMatches(entry: string, host: string, path: string, params: URLSearchParams): boolean {
  const e = splitEntry(entry);
  return hostMatches(host, e.host) && (e.path === null || pageMatches(path, params, e.path));
}

function longestHost<T>(table: Record<string, T>, host: string): [string, T] | null {
  let best: [string, T] | null = null;
  for (const [pattern, v] of Object.entries(table)) {
    if (hostMatches(host, pattern) && (!best || pattern.length > best[0].length)) best = [pattern, v];
  }
  return best;
}

/** The `blockLabels` word one of the host's labels names, or null. */
export function labelBlocked(host: string, words: string[] | undefined): string | null {
  if (!words?.length) return null;
  const labels = host.toLowerCase().replace(/\.+$/, "").split(".").slice(0, -1);
  for (const w of words) {
    const word = w.toLowerCase();
    if (labels.some((l) => l === word || (l.startsWith(word) && /^[0-9-]/.test(l.slice(word.length))))) return word;
  }
  return null;
}

const longestIn = (list: string[], host: string): string | null =>
  list.filter((p) => !p.includes("/") && hostMatches(host, p)).sort((a, b) => b.length - a.length)[0] ?? null;

/**
 * Whether the mode lets this page load. Order: the task's extra block, then its extra allow,
 * then the mode's per-host page rules, then its host lists, then its default.
 * Pages that are not on the web (about:, extension pages, files) are never blocked.
 */
export function decideUrl(url: string, state: Pick<PcState, "mode" | "allow" | "block">, file: ModesFile): Decision {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { block: false };
  }
  // Decide on the page a wrapper shows; three levels covers view-source of a Wayback snapshot of a proxy.
  let proxied = false;
  for (let i = 0; i < 3; i++) {
    const inner = unwrapUrl(u);
    if (!inner) break;
    if (/^https?:$/.test(u.protocol)) proxied = true;
    u = inner;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { block: false };
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  const path = decodePath(u.pathname || "/");
  const params = u.searchParams;
  const cfg = file.modes[state.mode];
  if (!cfg) return { block: false };
  const label = cfg.label;
  // A proxy (Translate, Wayback) shows a feed site on another host, where Algone's hiding never
  // runs, so strict modes send it to the site itself. Proxies of ordinary pages stay allowed.
  if (proxied && cfg.strict && isFeedSiteHost(host)) {
    return { block: true, reason: `${label} mode opens ${host} only on the site itself`, host };
  }

  if ((state.block ?? []).some((e) => entryMatches(e, host, path, params))) {
    return { block: true, reason: `Blocked for the current task`, host };
  }
  if ((state.allow ?? []).some((e) => entryMatches(e, host, path, params))) return { block: false };

  if (labelBlocked(host, cfg.blockLabels)) return { block: true, reason: `${label} mode blocks this site`, host };
  const rules = longestHost(cfg.paths, host);
  const hostBlocked = longestIn(cfg.block, host);
  const hostAllowed = longestIn(cfg.allow, host);
  // A whole-host block that is more specific than the page rules wins (store.steampowered.com).
  if (hostBlocked && (!rules || hostBlocked.length > rules[0].length)) {
    return { block: true, reason: `${label} mode blocks this site`, host };
  }
  if (rules) {
    // Page rules only apply where the mode lets the host in at all.
    if (cfg.default === "block" && !hostAllowed && !hostMatchesAny(cfg.allow, rules[0])) {
      return { block: true, reason: `${label} mode blocks this site`, host };
    }
    const r = rules[1];
    if ((r.block ?? []).some((p) => pageMatches(path, params, p))) {
      return { block: true, reason: `${label} mode blocks this page`, host };
    }
    if ((r.allow ?? []).some((p) => pageMatches(path, params, p))) return { block: false };
    return r.default === "block" ? { block: true, reason: `${label} mode blocks this page`, host } : { block: false };
  }
  if (hostAllowed) return { block: false };
  return cfg.default === "block" ? { block: true, reason: `${label} mode blocks this site`, host } : { block: false };
}

/** True for the hosts of Algone's supported sites (www., m. and mobile. count as the site). */
function isFeedSiteHost(host: string): boolean {
  return SITES.some((r) => r.hosts.some((h) => hostMatches(host, h.replace(/^(www|m|mobile)\./, ""))));
}

const hostMatchesAny = (list: string[], pattern: string) => list.some((p) => hostMatches(pattern, p));

/**
 * What a strict mode does to settings before the page view is computed: every supported site
 * on, every feed and algorithmic element hidden, no snooze, no break. Fun changes nothing.
 * Element choices that hide more (comments) are kept.
 */
export function applyPcMode(
  settings: Settings,
  runtime: Runtime,
  pc: PcState | null,
  file: ModesFile,
  rules: SiteRule[],
): { settings: Settings; runtime: Runtime } {
  if (!pc || !file.modes[pc.mode]?.strict) return { settings, runtime };
  const sites = { ...settings.sites };
  for (const rule of rules) {
    const site = sites[rule.id] ?? defaultSite();
    const elements: Record<string, boolean> = {};
    for (const [id, hidden] of Object.entries(site.elements)) {
      const el = rule.elements.find((e) => e.id === id);
      if (hidden || !el || el.class !== "algorithmic") elements[id] = hidden;
    }
    sites[rule.id] = { ...site, enabled: true, mode: "nofeed", elements };
  }
  return {
    settings: { ...settings, sites, breakUntil: 0 },
    runtime: { ...runtime, snoozes: {} },
  };
}

/** Parses what the native host sent. Returns null for anything malformed. */
export function parseHostReply(raw: unknown): Omit<PcState, "source"> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isPcMode(r.mode)) return null;
  const list = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 300).slice(0, 200) : undefined;
  const out: Omit<PcState, "source"> = { mode: r.mode, since: typeof r.since === "string" ? r.since : "" };
  if (typeof r.task === "string" && r.task) out.task = r.task.slice(0, 300);
  const allow = list(r.allow);
  const block = list(r.block);
  if (allow?.length) out.allow = allow;
  if (block?.length) out.block = block;
  return out;
}

/** True when the mode keeps every feed off and refuses loosening. */
export const isStrict = (pc: Pick<PcState, "mode"> | null | undefined, file: ModesFile): boolean =>
  !!pc && !!file.modes[pc.mode]?.strict;

/** The answer a strict mode gives to snoozes, breaks, barrier escapes and weakening changes. */
export function strictRefusal(pc: Pick<PcState, "mode"> | null | undefined, file: ModesFile): string | null {
  if (!pc || !isStrict(pc, file)) return null;
  return `${file.modes[pc.mode].label} mode is on. Switch modes to change this.`;
}

/** "Mode: Money (from your PC)", shown in the popup, settings and the blocked page. */
export function pcModeLine(pc: PcState, file: ModesFile): string {
  const label = file.modes[pc.mode]?.label ?? pc.mode;
  return `Mode: ${label} (${pc.source === "host" ? "from your PC" : "from this profile"})`;
}

/** Whether two states would make different decisions or show differently. Ignores nothing that is stored. */
export function samePcState(a: PcState | null | undefined, b: PcState | null | undefined): boolean {
  if (!a || !b) return a === b;
  const norm = (s: PcState) =>
    JSON.stringify([s.mode, s.since, s.source, s.task ?? "", s.allow ?? [], s.block ?? []]);
  return norm(a) === norm(b);
}

/** Whether the rules that decide pages changed (a reason to re-check open tabs). */
export function pcRulesChanged(a: PcState | null | undefined, b: PcState | null | undefined): boolean {
  const norm = (s: PcState | null | undefined) => (s ? JSON.stringify([s.mode, s.allow ?? [], s.block ?? []]) : "");
  return norm(a) !== norm(b);
}

/** Turns the native host's reply (or its absence) into the state to keep. */
export function pcStateFrom(raw: unknown, fallback: PcMode): PcState {
  const parsed = parseHostReply(raw);
  if (parsed && !(typeof raw === "object" && raw !== null && "error" in raw && (raw as { error?: unknown }).error)) {
    return { ...parsed, source: "host" };
  }
  return { mode: fallback, since: "", source: "profile" };
}

/**
 * The address of the page a wrapper really shows (view-source:, Reader View, Wayback, Translate),
 * through the same unwrapping `decideUrl` does. The blocked page shows and searches this one.
 */
export function pageShownBy(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  for (let i = 0; i < 3; i++) {
    const inner = unwrapUrl(u);
    if (!inner) break;
    u = inner;
  }
  return u.href;
}

/**
 * Frames inside a page: refused only when the mode names their site (its block list, the task's
 * block list) or the site is one of Algone's supported feed sites. A YouTube or Twitch player inside
 * Discord is stopped; logins, captchas and other helpers from unlisted hosts keep working.
 */
export function decideFrame(
  url: string,
  state: Pick<PcState, "mode" | "allow" | "block">,
  file: ModesFile,
  rules: Array<Pick<SiteRule, "hosts">>,
): Decision {
  const d = decideUrl(url, state, file);
  if (!d.block) return d;
  const cfg = file.modes[state.mode];
  const hostOf = (entry: string) => splitEntry(entry).host;
  const site = (h: string) => h.replace(/^(www|m|mobile)\./, "");
  const named =
    (state.block ?? []).some((e) => hostMatches(d.host, hostOf(e))) ||
    (cfg?.block ?? []).some((e) => hostMatches(d.host, hostOf(e))) ||
    !!labelBlocked(d.host, cfg?.blockLabels) ||
    rules.some((r) => r.hosts.some((h) => hostMatches(d.host, site(h))));
  return named ? d : { block: false };
}

/** The blocked page's address for a refused URL. `base` is the extension's blocked.html URL. */
export const blockedPageUrl = (base: string, url: string): string => `${base}?url=${encodeURIComponent(url)}`;

/**
 * Where a search box on the blocked page should go: the site's own search page, when the site has one
 * and the mode lets it load. `searchUrl` is the site's path prefix, such as "/results?search_query=".
 */
export function searchPageFor(
  url: string,
  state: Pick<PcState, "mode" | "allow" | "block">,
  file: ModesFile,
  rules: Array<Pick<SiteRule, "hosts" | "searchUrl" | "name">>,
): { name: string; base: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const rule = rules.find((r) => r.searchUrl && r.hosts.some((h) => hostMatches(u.hostname, h) || hostMatches(h, u.hostname)));
  if (!rule?.searchUrl) return null;
  const host = rule.hosts.includes(u.hostname) ? u.hostname : rule.hosts[0]!;
  const base = `https://${host}${rule.searchUrl}`;
  if (decideUrl(`${base}test`, state, file).block) return null;
  return { name: rule.name, base };
}

/** The bundled rule sets from packages/rules/modes.json. */
export const MODES = MODES_JSON as ModesFile;
