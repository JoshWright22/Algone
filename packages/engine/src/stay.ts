/**
 * The `stayOnPage` effect: a page the site moves you to by itself (a Twitch raid, a Kick host,
 * the next clip or video in a feed) is undone, and a small notice offers the link instead.
 * A move counts as asked for when a click, Enter, or Back/Forward came just before it.
 */

/** How long after a click or key press a move still counts as the user's. */
export const GESTURE_MS = 5_000;
/** More undos than this within a minute means the site insists, so Algone stops fighting it. */
const MAX_UNDOS = 2;
const UNDO_KEY = "algone-stay-undo";
const NOTICE_KEY = "algone-stay-notice";
const NOTICE_MAX_AGE_MS = 60_000;

// Page load counts as a gesture: a site settling its own address just after loading is not a move.
let lastGesture = 0;
let ownMove = "";
let installed = false;

const norm = (path: string) => path.toLowerCase().replace(/\/+$/, "") || "/";

/**
 * Pure part, for tests: is moving from `from` to `to` a move the user did not ask for?
 * Only same-site moves to another page count. Staying on the page (a query or hash change) and
 * moving within it (a channel's own tabs: /name to /name/videos and back) never do.
 */
export function isUnrequestedMove(from: string, to: string, msSinceGesture: number): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(from);
    b = new URL(to);
  } catch {
    return false;
  }
  if (a.origin !== b.origin) return false;
  if (msSinceGesture < GESTURE_MS) return false;
  const pa = norm(a.pathname);
  const pb = norm(b.pathname);
  if (pa === pb) return false;
  if (pa === "/" || pb === "/") return false;
  if (pb.startsWith(`${pa}/`) || pa.startsWith(`${pb}/`)) return false;
  return true;
}

/** Algone's own moves (Shorts to watch, subscriptions first) are never undone. */
export function markOwnMove(url: string): void {
  ownMove = new URL(url, location.href).href;
}

function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], summary, label");
}

function install(): void {
  if (installed) return;
  installed = true;
  const mark = () => {
    lastGesture = performance.now();
  };
  addEventListener("click", (e) => {
    if (e.isTrusted && isInteractive(e.target)) mark();
  }, true);
  addEventListener("auxclick", (e) => {
    if (e.isTrusted && isInteractive(e.target)) mark();
  }, true);
  addEventListener("keydown", (e) => {
    if (e.isTrusted && (e.key === "Enter" || e.key === " ")) mark();
  }, true);
  addEventListener("popstate", mark, true);
}

/** Starts listening for the user's own clicks. Call when the effect may be active. */
export function watchGestures(): void {
  install();
}

const sinceGesture = () => performance.now() - lastGesture;

function undoCount(): number[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(UNDO_KEY) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((t): t is number => typeof t === "number" && Date.now() - t < 60_000) : [];
  } catch {
    return [];
  }
}

function remember(to: string): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ to, at: Date.now() }));
  } catch {
    // Storage can be off; the move is still undone.
  }
}

/**
 * Called after an in-page move from `from` to the current address. Undoes an unrequested one
 * by loading `from` again, and returns true when it did.
 */
export function undoUnrequestedMove(from: string): boolean {
  const to = location.href;
  if (ownMove && ownMove === to) {
    ownMove = "";
    return false;
  }
  if (!isUnrequestedMove(from, to, sinceGesture())) return false;
  const undos = undoCount();
  if (undos.length >= MAX_UNDOS) {
    // The site keeps moving: let it, but say where the page came from.
    showMovedNotice(from, "back");
    return false;
  }
  try {
    sessionStorage.setItem(UNDO_KEY, JSON.stringify([...undos, Date.now()]));
  } catch {
    // Without storage the limit cannot be kept, so do not undo at all.
    return false;
  }
  remember(to);
  markOwnMove(from);
  location.replace(from);
  return true;
}

/**
 * A move to another document that the page's script started (not a link the user followed) is
 * stopped before it happens, where the browser has the Navigation API.
 */
export function guardDocumentMoves(active: () => boolean): void {
  const nav = (globalThis as { navigation?: EventTarget }).navigation;
  nav?.addEventListener("navigate", (event) => {
    const e = event as Event & {
      userInitiated?: boolean;
      cancelable: boolean;
      destination?: { url?: string; sameDocument?: boolean };
      hashChange?: boolean;
    };
    const to = e.destination?.url;
    if (!to || e.destination?.sameDocument || e.userInitiated || !e.cancelable || !active()) return;
    if (ownMove && new URL(to).href === ownMove) return;
    if (!isUnrequestedMove(location.href, to, sinceGesture())) return;
    e.preventDefault();
    showMovedNotice(to, "go");
  });
}

/** Shows the notice left by an undo before the page reloaded, if it is recent. */
export function showPendingNotice(): void {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(NOTICE_KEY);
    sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  try {
    const { to, at } = JSON.parse(raw) as { to: string; at: number };
    if (typeof to === "string" && Date.now() - at < NOTICE_MAX_AGE_MS) showMovedNotice(to, "go");
  } catch {
    // A damaged note shows nothing.
  }
}

/** The page's name for a notice: its path, without the query the site added ("?referrer=raid"). */
export function describeTarget(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host.replace(/^www\./, "")}${decodeURIComponent(u.pathname).replace(/\/$/, "")}`.slice(0, 80);
  } catch {
    return "";
  }
}

/**
 * A small notice in the page's corner: "go" offers the page the site wanted to open,
 * "back" offers the page the user was on. Built from text nodes only, inside a shadow root so the site's styles stay out.
 */
export function showMovedNotice(url: string, kind: "go" | "back"): void {
  document.querySelector("[data-algone-moved]")?.remove();
  let target: URL;
  try {
    target = new URL(url, location.href);
  } catch {
    return;
  }
  if (target.origin !== location.origin) return;
  const host = document.createElement("div");
  host.setAttribute("data-algone-moved", kind);
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    .box { position: fixed; left: 16px; bottom: 16px; z-index: 2147483001; max-width: 340px;
      font: 14px/1.4 system-ui, sans-serif; color: #f4f4f5; background: #18181b; border: 1px solid #3f3f46;
      border-radius: 10px; padding: 12px 14px; box-shadow: 0 6px 24px rgba(0,0,0,.35); }
    p { margin: 0 0 8px; }
    a, button { font: inherit; color: #18181b; background: #e4e4e7; border: 0; border-radius: 6px;
      padding: 4px 10px; margin-right: 6px; text-decoration: none; cursor: pointer; }
  `;
  const box = document.createElement("div");
  box.className = "box";
  box.setAttribute("role", "status");
  const text = document.createElement("p");
  const name = describeTarget(target.href);
  text.textContent = kind === "go"
    ? `Algone kept you on this page. The site tried to take you to ${name}.`
    : `The site moved you here by itself. You were on ${name}.`;
  const link = document.createElement("a");
  if (kind === "go") target.searchParams.delete("referrer");
  link.href = target.href;
  link.textContent = kind === "go" ? "Go there" : "Go back";
  link.setAttribute("data-algone-moved-go", "");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Stay";
  close.addEventListener("click", () => host.remove());
  box.append(text, link, close);
  root.append(style, box);
  (document.body ?? document.documentElement).appendChild(host);
}
