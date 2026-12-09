import { defaultRuntime, emptyHealthyStore, isPcMode, migrateSettings, type PcState } from "@algone/core";
import { SITES } from "@algone/rules";
import { api } from "./browser";
import type { Stored } from "./messages";

/** The build's own mode, used until (or when) the PC's native host answers. */
export const profilePc = (): PcState => ({ mode: PROFILE_MODE, since: "", source: "profile" });

/** A stored PC mode, checked, or the profile's fallback. */
export function pcOrFallback(raw: unknown): PcState {
  const p = raw as Partial<PcState> | undefined;
  return p && isPcMode(p.mode) && (p.source === "host" || p.source === "profile") ? (p as PcState) : profilePc();
}

/** The PC mode this personal build follows. Null in other builds, which have no modes. */
export async function loadPc(): Promise<PcState | null> {
  if (!PERSONAL) return null;
  const { pc } = (await api.storage.local.get("pc")) as { pc?: unknown };
  return pcOrFallback(pc);
}

/** Reads all state, with defaults, so a missing key behaves like a fresh install. */
export async function loadState(): Promise<Stored> {
  const raw = (await api.storage.local.get([
    "settings",
    "runtime",
    "queue",
    "feeds",
    "rulesOverlay",
    "healthy",
  ])) as Partial<Stored>;
  return {
    settings: migrateSettings(raw.settings, SITES),
    runtime: { ...defaultRuntime(), ...raw.runtime },
    queue: raw.queue ?? [],
    feeds: raw.feeds ?? { sources: [], items: [] },
    rulesOverlay: raw.rulesOverlay ?? null,
    healthy: { ...emptyHealthyStore(), ...raw.healthy },
  };
}
