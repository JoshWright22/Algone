// Discord web app on hand-built fixtures (tests/fixtures/discord/make.mjs). These prove the
// rules hide the pull-in parts and leave messaging, search, servers and settings usable.
import type { Page } from "@playwright/test";
import { expect, getStorage, isHiddenEl, isVisibleEl, setStorage, test, waitAttrs } from "./harness";

const FRIENDS = "https://discord.com/channels/@me";
const DM = "https://discord.com/channels/@me/100000000000000001";
const SERVER = "https://discord.com/channels/200000000000000001/400000000000000001";
const DISCOVERY = "https://discord.com/discovery/servers";
const SHOP = "https://discord.com/shop";

const SERVERS = '[data-list-id="guildsnav"] [role="group"][aria-label="Servers"]';

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await waitAttrs(page);
}

async function allVisible(page: Page, selectors: string[]): Promise<void> {
  for (const s of selectors) expect(await isVisibleEl(page, s), `${s} must stay visible`).toBe(true);
}

async function allHidden(page: Page, selectors: string[]): Promise<void> {
  for (const s of selectors) expect(await isHiddenEl(page, s), `${s} must be hidden`).toBe(true);
}

test("discord friends page: pull-ins hidden, DMs, friends, servers and settings kept", async ({ h }) => {
  const page = await h.context.newPage();
  await open(page, FRIENDS);
  await allHidden(page, [
    "#discover-item",
    'nav[class*="privateChannels_"] li:has(a[href="/store"])',
    'nav[class*="privateChannels_"] li:has(a[href="/shop"])',
    'nav[class*="privateChannels_"] li:has(a[href="/quest-home"])',
    "aside.refresh-active-now",
    `${SERVERS} [class*="listItem_"] [class*="item__"][class*="small__"]`,
    `${SERVERS} [class*="lowerBadge_"]`,
    `${SERVERS} [class*="upperBadge_"]`,
    '[class*="unreadMentionsIndicatorTop_"]',
  ]);
  await allVisible(page, [
    // DM unreads in the server bar are messages to Josh, so they stay.
    "#dm-badge",
    "#dm-unread [class*=\"item__\"]",
    '[data-list-item-id="guildsnav___home"]',
    '[data-guilds-bar-home] [class*="selected__"]',
    `${SERVERS} [role="treeitem"]`,
    '[data-list-item-id="guildsnav___create-join-button"]',
    'nav[class*="privateChannels_"] a[href="/channels/@me/100000000000000002"]',
    'nav[class*="privateChannels_"] a[href="/message-requests"]',
    'nav[class*="privateChannels_"] [class*="searchBar_"] button',
    '[data-list-id="people-list"]',
    'input[role="searchbox"]',
    'button[aria-label="User Settings"]',
    'button[aria-label="Mute"]',
    'div[class*="page_"]',
  ]);
  // Every server icon is still clickable.
  const icons = page.locator(`${SERVERS} [role="treeitem"]`);
  expect(await icons.count()).toBe(4);
  for (let i = 0; i < 4; i++) expect(await icons.nth(i).isVisible()).toBe(true);
});

test("discord DM: composer types, search and calls stay, gift upsell hidden", async ({ h }) => {
  const page = await h.context.newPage();
  await open(page, DM);
  const composer = page.locator('form [role="textbox"][data-slate-editor="true"]');
  await composer.click();
  await page.keyboard.type("hello");
  expect(await composer.textContent()).toContain("hello");
  await allVisible(page, [
    '[class*="searchBar_"] [role="combobox"]',
    '[aria-label="Start Voice Call"]',
    '[aria-label="Start Video Call"]',
    '[aria-label="Add Emoji"]',
    '[aria-label="More message options"]',
    'nav[class*="privateChannels_"] a[href^="/channels/@me/"]',
  ]);
  await allHidden(page, ['form [aria-label="Send a gift"]']);
});

test("discord server: channels and chat stay, boost row hidden, channel unreads are a toggle", async ({ h }) => {
  const page = await h.context.newPage();
  await open(page, SERVER);
  await allVisible(page, [
    'ul[aria-label="Channels"] a[href^="/channels/"]',
    'a[aria-label="Study Room (voice channel)"]',
    'a[aria-label="homework-help (text channel)"]',
    'form [role="textbox"]',
    '[class*="searchBar_"] [role="combobox"]',
    // The selected server keeps its marker; others lose their unread dot.
    `${SERVERS} [class*="selected__"]`,
    // Channel unread marks start visible (extra).
    '[class*="modeUnreadImportant_"] > [class*="unread_"]',
    '[class*="newBadge_"]',
  ]);
  await allHidden(page, ["#boost-row", `${SERVERS} [class*="item__"][class*="small__"]`]);

  const settings = await getStorage(h, "settings");
  settings.sites.discord.elements.channelUnreads = true;
  await setStorage(h, { settings });
  await page.waitForFunction(() => document.documentElement.getAttribute("data-algone-hide")?.includes("discord.channelUnreads"));
  await allHidden(page, ['[class*="modeUnreadImportant_"] > [class*="unread_"]', '[class*="newBadge_"]', '[class*="unreadBar_"]']);
  await allVisible(page, ['a[aria-label="homework-help (text channel)"]', 'form [role="textbox"]']);
});

test("discord Discover and Shop pages are hidden, the app around them is not", async ({ h }) => {
  const page = await h.context.newPage();
  await open(page, DISCOVERY);
  expect(await page.getAttribute("html", "data-algone-route")).toBe("discovery");
  await allHidden(page, ['div[class*="page_"]', '[class*="sidebarList_"]:has(nav[role="tablist"])']);
  await allVisible(page, ['[data-list-item-id="guildsnav___home"]', `${SERVERS} [role="treeitem"]`, 'button[aria-label="User Settings"]']);

  await open(page, SHOP);
  expect(await page.getAttribute("html", "data-algone-route")).toBe("store");
  await allHidden(page, ['div[class*="page_"]']);
  await allVisible(page, ['nav[class*="privateChannels_"] a[href^="/channels/@me/"]', '[data-list-item-id="guildsnav___home"]']);
});

test("discord in-app navigation: Discover hides only while it is open", async ({ h }) => {
  const page = await h.context.newPage();
  await open(page, FRIENDS);
  expect(await isVisibleEl(page, 'div[class*="page_"]')).toBe(true);
  await page.evaluate(() => {
    history.pushState({}, "", "/discovery/servers");
    document.body.append(document.createElement("div"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.algoneRoute === "discovery");
  expect(await isHiddenEl(page, 'div[class*="page_"]')).toBe(true);
  await page.evaluate(() => {
    history.pushState({}, "", "/channels/@me");
    document.body.append(document.createElement("div"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.algoneRoute === "");
  expect(await isVisibleEl(page, 'div[class*="page_"]')).toBe(true);
});

test("discord site off shows everything again", async ({ h }) => {
  const settings = await getStorage(h, "settings");
  settings.sites.discord.enabled = false;
  await setStorage(h, { settings });
  const page = await h.context.newPage();
  await open(page, FRIENDS);
  await allVisible(page, ["#discover-item", "aside.refresh-active-now", `${SERVERS} [class*="lowerBadge_"]`]);
});
