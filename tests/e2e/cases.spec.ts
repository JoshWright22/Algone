// Fixture cases: tests/fixtures/<site>/cases.json lists pages, the fixture each one serves,
// what the default rules must hide there, and what must stay visible.
//   { "cases": [{ "name": "...", "url": "https://host/path", "fixture": "file without .html",
//                 "hidden": ["selector"], "visible": ["selector"] }] }
// Every "hidden" selector must match at least one element, and every match must be hidden.
// Every "visible" selector must match, and its first match must be visible.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitAttrs } from "./harness";

interface Case {
  name: string;
  url: string;
  fixture: string;
  hidden?: string[];
  visible?: string[];
}

const ROOT = "tests/fixtures";
const sites = readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, "cases.json")));

for (const site of sites) {
  const { cases } = JSON.parse(readFileSync(join(ROOT, site, "cases.json"), "utf8")) as { cases: Case[] };
  test(`${site}: fixture cases`, async ({ h }) => {
    for (const c of cases) {
      const html = readFileSync(join(ROOT, site, `${c.fixture}.html`), "utf8");
      const target = new URL(c.url);
      // Added after the harness's own routes, so this one wins for this page.
      const match = (u: URL) => u.hostname === target.hostname && u.pathname === target.pathname;
      const serve = (route: import("@playwright/test").Route) => route.request().resourceType() === "document"
        ? route.fulfill({ status: 200, contentType: "text/html", body: html })
        : route.fulfill({ status: 204, body: "" });
      await h.context.route(match, serve);
      const page = await h.context.newPage();
      await page.goto(c.url);
      await waitAttrs(page);
      await page.waitForTimeout(150);
      const state = await page.evaluate(({ hidden, visible }) => {
        const shown = (e: Element) => {
          if (e.getClientRects().length === 0) return false;
          let n: Element | null = e;
          while (n) {
            if (getComputedStyle(n).display === "none") return false;
            n = n.parentElement;
          }
          return e.getBoundingClientRect().right > 0;
        };
        return {
          hidden: hidden.map((s) => {
            const els = [...document.querySelectorAll(s)];
            return els.length === 0 ? "missing" : els.some(shown) ? "visible" : "hidden";
          }),
          visible: visible.map((s) => {
            const e = document.querySelector(s);
            return !e ? "missing" : shown(e) ? "visible" : "hidden";
          }),
        };
      }, { hidden: c.hidden ?? [], visible: c.visible ?? [] });
      (c.hidden ?? []).forEach((s, i) => expect(state.hidden[i], `${site} ${c.name}: ${s} must be hidden`).toBe("hidden"));
      (c.visible ?? []).forEach((s, i) => expect(state.visible[i], `${site} ${c.name}: ${s} must stay visible`).toBe("visible"));
      await page.close();
      await h.context.unroute(match, serve);
    }
  });
}
