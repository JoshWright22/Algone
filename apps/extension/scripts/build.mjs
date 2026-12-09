// Builds the extension for each browser. Output is not minified, so reviewers read what runs.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "..");
const root = resolve(app, "../..");
const { values: args } = parseArgs({
  options: {
    target: { type: "string", default: "all" },
    version: { type: "string" },
    test: { type: "boolean", default: false },
    "no-remote-rules": { type: "boolean", default: false },
    "out-dir": { type: "string" },
    "build-rev": { type: "string" },
    // Personal Firefox build: follows the PC's mode through a native messaging host.
    personal: { type: "boolean", default: false },
    "profile-mode": { type: "string", default: "fun" },
    "native-host-name": { type: "string", default: "algone_mode" },
  },
});

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = args.version ?? pkg.version;
const TARGETS = ["chrome", "edge", "firefox", "safari"];
const targets = args.target === "all" ? TARGETS : args.target.split(",");
const PERSONAL = args.personal;
const PROFILE_MODE = args["profile-mode"];
const NATIVE_HOST = args["native-host-name"];
if (PERSONAL) {
  if (!["draw", "money", "fun"].includes(PROFILE_MODE)) throw new Error(`--profile-mode must be draw, money or fun, not ${PROFILE_MODE}`);
  if (!/^[a-z0-9_]+(\.[a-z0-9_]+)*$/i.test(NATIVE_HOST)) throw new Error(`Bad --native-host-name: ${NATIVE_HOST}`);
  // The personal build is for Firefox. A Chromium copy is allowed only as a test build (no native host there).
  if (targets.some((t) => t !== "firefox" && !(args.test && t === "chrome"))) {
    throw new Error("--personal builds target firefox (chrome only together with --test)");
  }
}
const outRoot = args["out-dir"] ? resolve(args["out-dir"]) : join(app, "dist");

function buildRev() {
  try {
    return Number(execSync("git log -1 --format=%ct", { cwd: root }).toString().trim());
  } catch {
    return 0;
  }
}
const BUILD_REV = args["build-rev"] ? Number(args["build-rev"]) : buildRev();

const { SITES, compileSiteCss, BASE_CSS } = await (async () => {
  const out = join(app, "dist", ".tools", "rules.mjs");
  await build({
    entryPoints: [join(root, "packages/rules/src/index.ts")],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  return import(`file:///${out.replaceAll("\\", "/")}`);
})();

/** Embedded players (youtube.com/embed/...) on any page: their own entry, in every frame. */
const embedMatches = (s) => (s.embeds ? s.embeds.hosts.flatMap((h) => s.embeds.paths.map((p) => `https://${h}${p}`)) : []);

function manifest(target) {
  const siteHosts = SITES.flatMap((s) => s.hosts.map((h) => `https://${h}/*`));
  const embedHosts = SITES.flatMap((s) => (s.embeds?.hosts ?? []).map((h) => `https://${h}/*`));
  const hosts = [...new Set([...siteHosts, ...embedHosts])];
  const m = {
    manifest_version: 3,
    name: "Algone: Algorithm Control",
    short_name: "Algone",
    version,
    description: "Replace algorithmic feeds with something you control. Works in your browser, stored on your device.",
    homepage_url: "https://joshwright22.github.io/Algone/",
    icons: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 128: "icons/icon-128.png" },
    action: {
      default_title: "Algone",
      default_popup: "popup.html",
      default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png" },
    },
    options_ui: { page: "options.html", open_in_tab: true },
    permissions: ["storage", "alarms", "scripting"],
    host_permissions: hosts,
    // github.com is a supported site, so "Sign in with GitHub" needs no extra permission.
    optional_host_permissions: ["https://en.wikipedia.org/*"],
    content_scripts: [
      ...SITES.map((s) => {
        // The site's own embed pages are left to the embed entry below, so the script runs once.
        const own = embedMatches(s).filter((m) => s.hosts.some((h) => m.startsWith(`https://${h}/`)));
        return {
          matches: s.hosts.map((h) => `https://${h}/*`),
          ...(own.length ? { exclude_matches: own } : {}),
          css: ["css/base.css", `css/${s.id}.css`],
          js: ["content.js"],
          run_at: "document_start",
          all_frames: false,
        };
      }),
      ...SITES.filter((s) => s.embeds).map((s) => ({
        matches: embedMatches(s),
        css: ["css/base.css", `css/${s.id}.css`],
        js: ["content.js"],
        run_at: "document_start",
        all_frames: true,
      })),
    ],
    web_accessible_resources: [{ resources: ["panel.html", "panel.js", "theme.css", "fonts/*"], matches: siteHosts }],
  };
  if (target === "chrome" || target === "edge") {
    m.background = { service_worker: "background.js" };
    m.minimum_chrome_version = "116";
  } else if (target === "firefox") {
    m.background = { scripts: ["background.js"] };
    m.browser_specific_settings = {
      gecko: {
        id: "algone@joshwright22.github.io",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
      gecko_android: { strict_min_version: "142.0" },
    };
  } else {
    m.background = { scripts: ["background.js"], persistent: false };
  }
  if (PERSONAL) {
    // Blocks pages the PC's mode refuses, on any site, and asks the native host for the mode.
    // Chromium has no blocking webRequest in MV3; its (test-only) copy redirects from webNavigation.
    const extra = target === "firefox"
      ? ["nativeMessaging", "webRequest", "webRequestBlocking", "webNavigation", "tabs"]
      : ["nativeMessaging", "webNavigation", "tabs"];
    m.permissions.push(...extra);
    m.host_permissions.push("<all_urls>");
    // The blocked page replaces the refused page, so pages must be able to navigate to it.
    m.web_accessible_resources.push({
      resources: ["blocked.html", "blocked.js", "theme.css", "fonts/*", "icons/*"],
      matches: ["<all_urls>"],
    });
  }
  if (args.test) {
    // Test builds also run on a local host for the Firefox smoke test.
    const local = "http://youtube.localhost/*";
    m.host_permissions.push(local);
    m.content_scripts[0].matches.push(local);
    m.web_accessible_resources[0].matches.push(local);
    // The Firefox smoke test also frames a local YouTube embed.
    const embedEntry = m.content_scripts.find((c) => c.all_frames && c.matches.some((x) => x.includes("youtube")));
    if (embedEntry) {
      embedEntry.matches.push("http://youtube.localhost/embed/*");
      m.content_scripts[0].exclude_matches = [...(m.content_scripts[0].exclude_matches ?? []), "http://youtube.localhost/embed/*"];
    }
    if (!m.permissions.includes("tabs")) m.permissions.push("tabs");
  }
  return m;
}

async function one(target) {
  const out = join(outRoot, target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "css"), { recursive: true });
  await build({
    entryPoints: {
      background: join(app, "src/background.ts"),
      content: join(app, "src/content.ts"),
      popup: join(app, "src/ui/popup.ts"),
      options: join(app, "src/ui/options.ts"),
      unlock: join(app, "src/ui/unlock.ts"),
      panel: join(app, "src/ui/panel.ts"),
      welcome: join(app, "src/ui/welcome.ts"),
      blocked: join(app, "src/ui/blocked.ts"),
    },
    outdir: out,
    bundle: true,
    format: "iife",
    target: "es2022",
    charset: "utf8",
    minify: false,
    logLevel: "warning",
    define: {
      SHOW_TIPS: String(target !== "safari"),
      REMOTE_RULES: String(!args["no-remote-rules"] && !PERSONAL),
      TEST_HOOKS: String(args.test),
      BUILD_REV: String(BUILD_REV),
      BUILD_TARGET: JSON.stringify(target),
      PERSONAL: String(PERSONAL),
      PROFILE_MODE: JSON.stringify(PERSONAL ? PROFILE_MODE : "fun"),
      NATIVE_HOST: JSON.stringify(NATIVE_HOST),
    },
  });
  writeFileSync(join(out, "css/base.css"), BASE_CSS);
  for (const s of SITES) writeFileSync(join(out, `css/${s.id}.css`), compileSiteCss(s));
  cpSync(join(app, "src/ui/theme.css"), join(out, "theme.css"));
  cpSync(join(app, "public"), out, { recursive: true });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest(target), null, 2)}\n`);
  // Read by the extension to notice that the updater replaced its files (installs outside a store).
  const info = { version, rev: BUILD_REV, target, ...(PERSONAL ? { personal: true, profileMode: PROFILE_MODE } : {}) };
  writeFileSync(join(out, "build.json"), `${JSON.stringify(info)}\n`);
}

for (const t of targets) await one(t);
rmSync(join(app, "dist", ".tools"), { recursive: true, force: true });
const personalNote = PERSONAL ? `, personal (${PROFILE_MODE}, host ${NATIVE_HOST})` : "";
console.log(`Built ${targets.join(", ")} at version ${version}, rev ${BUILD_REV}${personalNote}`);
