import { decideUrl, isStrict, MODES, pcModeLine, searchPageFor, type PcState } from "@algone/core";
import { SITES } from "@algone/rules";
import { api } from "../browser";
import { send } from "../messages";
import { loadPc, loadState, profilePc } from "../state";
import { applyTheme, h, mount } from "./h";

const root = document.getElementById("root")!;

/** The refused address, when it is a web page. Anything else is shown as nothing. */
function refusedUrl(): string {
  const raw = new URLSearchParams(location.search).get("url") ?? "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

function goBack(): void {
  if (history.length > 1) history.back();
  else void send({ t: "closeTab" });
}

function searchBox(url: string, pc: PcState): HTMLElement | null {
  const target = searchPageFor(url, pc, MODES, SITES);
  if (!target) return null;
  const input = h("input", {
    id: "search",
    type: "search",
    placeholder: `Search ${target.name}`,
    "aria-label": `Search ${target.name}`,
    autofocus: true,
  }) as HTMLInputElement;
  return h(
    "form",
    {
      class: "row",
      id: "search-form",
      onsubmit: (e: Event) => {
        e.preventDefault();
        const q = input.value.trim();
        if (q) location.assign(`${target.base}${encodeURIComponent(q)}`);
      },
    },
    input,
    h("button", { class: "primary", type: "submit" }, "Search"),
  );
}

async function render(): Promise<void> {
  const state = await loadState();
  applyTheme(state.settings.theme);
  const pc = (await loadPc()) ?? profilePc();
  const url = refusedUrl();
  const decision = url ? decideUrl(url, pc, MODES) : { block: false as const };
  const label = MODES.modes[pc.mode]?.label ?? pc.mode;
  mount(
    root,
    h(
      "main",
      { class: "page", id: "blocked", "data-mode": pc.mode },
      h("h1", {}, decision.block ? `Blocked in ${label} mode` : "This page is allowed now"),
      h("p", { class: "muted", id: "mode-line" }, pcModeLine(pc, MODES)),
      decision.block ? h("p", { class: "lead", id: "why" }, `${decision.reason}.`) : null,
      pc.task ? h("p", { id: "task" }, `Task: ${pc.task}`) : null,
      url ? h("p", { class: "muted small", id: "url", style: "word-break:break-all" }, url) : null,
      decision.block ? searchBox(url, pc) : null,
      h(
        "div",
        { class: "actions" },
        h("button", { class: "ghost", id: "back", onclick: goBack }, "Back"),
        // Only when the mode changed and now lets the page load. Strict modes never get a way past.
        !decision.block && url ? h("a", { class: "primary", id: "open", href: url }, "Open it") : null,
      ),
      decision.block && !isStrict(pc, MODES) ? h("p", { class: "muted small" }, "Your current task blocks this page.") : null,
    ),
  );
  if (decision.block) document.getElementById("search")?.focus();
}

void render();
api.storage.onChanged.addListener((changes) => {
  if (changes.pc || changes.settings) void render();
});
