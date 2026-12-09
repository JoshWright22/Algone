import { applyPcMode, computeView, effectiveRule, isStale, MODES } from "@algone/core";
import { embedSiteFor, siteForHost, SITES, type SiteRule } from "@algone/rules";
import { moveTo, primeRoutes, start, type PagePayload, type PageHost, type PageSite } from "@algone/engine";
import { api, now } from "./browser";
import { send } from "./messages";
import { startPcGuard } from "./pcGuard";
import { loadPc, loadState } from "./state";

function pageSite(rule: SiteRule): PageSite {
  return {
    id: rule.id,
    routes: rule.routes,
    ...(rule.tuned ? { tuned: rule.tuned } : {}),
    ...(rule.player ? { player: rule.player } : {}),
    ...(rule.slot ? { slot: rule.slot } : {}),
    ...(rule.subscriptionsPath ? { subscriptionsPath: rule.subscriptionsPath } : {}),
    ...(rule.capture ? { capture: rule.capture } : {}),
    effects: rule.elements.flatMap((e) =>
      e.effect
        ? [{ id: e.id, effect: e.effect, ...(e.effectSelector ? { selector: e.effectSelector } : {}) }]
        : [],
    ),
  };
}

const hostname = TEST_HOOKS && location.hostname === "youtube.localhost" ? "www.youtube.com" : location.hostname;
/**
 * A site's player embedded in another page (a YouTube player on a news site). Algone runs in
 * that frame only to hide the player's own suggestions: no panels, no popup answers, no PC guard.
 */
const embed = embedSiteFor(hostname, location.pathname);

function main(): void {
  const bundled = embed ?? siteForHost(hostname);
  if (!bundled) return;
  primeRoutes(bundled.routes);

  const payload = async (): Promise<PagePayload> => {
    const state = await loadState();
    const rule = effectiveRule(bundled, state.rulesOverlay);
    // Strict PC modes keep every feed off, whatever the settings say.
    const { settings, runtime } = applyPcMode(state.settings, state.runtime, await loadPc(), MODES, SITES);
    return {
      site: pageSite(rule),
      view: computeView(settings, runtime, rule, now(), state.rulesOverlay),
      overlayCss: state.rulesOverlay?.sites[rule.id]?.css ?? "",
    };
  };

  const host: PageHost = {
    payload,
    onPayload(cb) {
      api.storage.onChanged.addListener(() => {
        // After an update the old script loses its context, and must stop.
        if (!api.runtime?.id) {
          stop();
          return;
        }
        void payload().then(cb);
      });
    },
    async applyCss(css) {
      try {
        return (await send({ t: "overlayCss", css })).ok;
      } catch {
        return false;
      }
    },
    hint() {},
    // Panels belong to the top page; an embedded player gets none.
    extension: embed ? undefined : {
      panelUrl: (kind) =>
        api.runtime.getURL(`panel.html?kind=${kind}&site=${bundled.id}&url=${encodeURIComponent(location.href)}`),
      capture: (items) => void send({ t: "capture", site: bundled.id, items }),
      feedItems: (items) => void send({ t: "feedItems", site: bundled.id, items }).catch(() => undefined),
    },
  };

  const stop = start(host);
  if (embed) return;
  countPickedMinutes();

  api.runtime.onMessage.addListener((msg: { t: string }, _sender, reply) => {
    if (msg.t === "whichSite") {
      const title = document.title;
      const feed = document.querySelector('link[rel="alternate"][type="application/rss+xml"]');
      reply({ site: bundled.id, url: location.href, title, feedUrl: feed?.getAttribute("href") ?? "" });
    } else if (msg.t === "launchPassed") {
      sessionStorage.setItem("algone-launch-passed", "1");
      void payload().then((p) => {
        document.querySelector('iframe[data-algone-panel="launch"]')?.remove();
        void p;
      });
      reply({});
    } else if (msg.t === "closePanel") {
      document.querySelector(`iframe[data-algone-panel="${(msg as unknown as { kind: string }).kind}"]`)?.remove();
      reply({});
    } else if (msg.t === "go") {
      const to = (msg as unknown as { path: string }).path;
      if (to.startsWith("/") && !to.startsWith("//")) moveTo(to, false);
      reply({});
    }
    return false;
  });

  void loadState().then((s) => {
    if (s.settings.ruleUpdates && isStale(s.runtime.lastRuleCheck, now())) {
      void send({ t: "rulesCheck" }).catch(() => undefined);
    }
  });
}

/**
 * Time spent on a page opened from the healthy batch counts toward the daily budget:
 * one tick per minute while the tab is visible. Leaving through the site's own links
 * keeps counting until the tab session ends.
 */
function countPickedMinutes(): void {
  const KEY = "algone-picked";
  if (location.hash.includes("algone-pick")) {
    sessionStorage.setItem(KEY, "1");
    history.replaceState(history.state, "", location.href.replace(/#algone-pick$/, ""));
  }
  setInterval(() => {
    if (sessionStorage.getItem(KEY) === "1" && !document.hidden && api.runtime?.id) {
      void send({ t: "healthyMinute" }).catch(() => undefined);
    }
  }, 60_000);
}

// The PC guard watches top-level pages; the background already blocks refused frames.
if (!embed) startPcGuard();
main();
