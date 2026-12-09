// Hand-built Discord web app pages. The structure mirrors sanitized snapshots of the signed-in
// app (December 2026): Discord's hashed class names (name_hash), aria labels, data-list-id and
// data-list-item-id. Every name, id and hash suffix here is made up.
//   node tests/fixtures/discord/make.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const page = (body) => `<!-- hand-built -->
<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title>
<style>
body { margin: 0; font: 14px sans-serif; }
[class*="content_"] { display: flex; }
[class*="sidebar_"] { display: flex; }
nav[class*="guilds_"] { width: 72px; }
[class*="listItem_"] { position: relative; min-height: 48px; }
[class*="item__"] { display: block; width: 8px; height: 8px; }
[role="treeitem"] { display: block; width: 48px; height: 48px; }
[class*="sidebarList_"] { width: 240px; }
[class*="page_"] { flex: 1; min-height: 400px; }
[class*="nowPlayingColumn_"] { width: 300px; min-height: 100px; }
[class*="lowerBadge_"], [class*="upperBadge_"] { display: block; width: 16px; height: 16px; }
</style></head><body>
<div class="appMount_Fx1aaa"><div class="app_Fx2bbb">${body}</div></div>
</body></html>
`;

// One server-bar item. `pill` is "unread", "selected", or "" (no pill showing).
const guild = (id, label, { pill = "", badge = 0, voice = false } = {}) => `
<div class="listItem_Fx3ccc">
  <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd${pill === "unread" ? " visible__Fx4dd small__Fx4dd" : ""}${pill === "selected" ? " visible__Fx4dd selected__Fx4dd" : ""}"></span></div>
  <span><div class="blobContainer_Fx5eee"><div class="wrapper_Fx6fff">
    <svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48"><div data-dnd-name="${label}">
      <div class="wrapper_Fx7ggg" role="treeitem" data-list-item-id="guildsnav___${id}" tabindex="-1" aria-level="1" aria-selected="${pill === "selected"}"><span class="hiddenVisually_Fx8hhh">${label}</span><span class="acronym_Fx9iii">${label.slice(0, 2)}</span></div>
    </div></foreignObject></svg>
    ${badge ? `<div class="lowerBadge_Fx6fff"><div class="numberBadge_Fx0jjj">${badge}</div></div>` : ""}
    ${voice ? `<div class="upperBadge_Fx6fff"><div class="iconBadge_Fx0jjj"></div></div>` : ""}
  </div></div></span>
  <div class="wrapper_Fx1kkk" aria-hidden="true"><div class="target_Fx1kkk" data-dnd-name="${label}"></div></div>
</div>`;

const servers = (selectedId) => `
<nav class="wrapper_Fx2lll guilds_Fx2lll" aria-label="Servers sidebar">
  <div class="unreadMentionsIndicatorTop_Fx3mmm"><div class="bar_Fx4nnn unreadMentionsBar_Fx3mmm unread_Fx4nnn active_Fx4nnn" aria-hidden="true"><span class="text_Fx4nnn">New mentions</span></div></div>
  <div class="tree_Fx3mmm" role="tree" tabindex="0" data-list-id="guildsnav">
    <div class="scroller_Fx3mmm">
      <div class="tutorialContainer_Fx5ooo" data-guilds-bar-home="true"><div class="listItem_Fx3ccc">
        <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd${selectedId === "home" ? " visible__Fx4dd selected__Fx4dd" : ""}"></span></div>
        <span><div class="listItemWrapper_Fx6ppp"><div class="wrapper_Fx6fff"><svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48">
          <div class="childWrapper_Fx7ggg" role="treeitem" data-list-item-id="guildsnav___home" tabindex="-1" aria-level="1" aria-selected="${selectedId === "home"}"><span class="hiddenVisually_Fx8hhh">Direct Messages</span></div>
        </foreignObject></svg></div></div></span>
      </div></div>
      <div class="stack_Fx7qqq" role="group" aria-label="Direct Messages">
        <div class="listItem_Fx3ccc" id="dm-unread">
          <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd visible__Fx4dd small__Fx4dd"></span></div>
          <span><div class="wrapper_Fx6fff"><svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48">
            <a class="wrapper_Fx7ggg" role="treeitem" href="/channels/@me/100000000000000001" data-list-item-id="guildsnav___100000000000000001" aria-label="2 mentions, Sample Friend"></a>
          </foreignObject></svg><div class="lowerBadge_Fx6fff" id="dm-badge"><div class="numberBadge_Fx0jjj">2</div></div></div></span>
        </div>
      </div>
      <div class="listItem_Fx3ccc"><div class="guildSeparator_Fx8rrr"></div></div>
      <div class="stack_Fx7qqq" role="group" aria-label="Servers">
        ${guild("200000000000000001", "Sample Study Group", { pill: selectedId === "200000000000000001" ? "selected" : "unread" })}
        ${guild("200000000000000002", "Sample Game Club", { badge: 5, voice: true })}
        <div class="folderGroup_Fx9sss">
          <div class="listItem_Fx3ccc">
            <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd visible__Fx4dd small__Fx4dd"></span></div>
            <div class="folderHeader_Fx9sss" data-dnd-name="Folder"><div class="folderButton_Fx9sss" role="treeitem" data-list-item-id="guildsnav___300000001" aria-expanded="true"><span class="hiddenVisually_Fx8hhh">Sample folder</span></div></div>
          </div>
          <ul role="group">${guild("200000000000000003", "Sample Art Corner", { pill: "unread", badge: 1 })}</ul>
        </div>
      </div>
      <div class="tutorialContainer_Fx5ooo"><div class="listItem_Fx3ccc"><span><div class="listItemWrapper_Fx6ppp"><div class="wrapper_Fx6fff"><svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48">
        <div class="circleIconButton_Fx0ttt" aria-label="Add a Server" role="treeitem" data-list-item-id="guildsnav___create-join-button" tabindex="-1"></div>
      </foreignObject></svg></div></div></span></div></div>
      <div class="listItem_Fx3ccc" id="discover-item">
        <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd"></span></div>
        <span><div class="listItemWrapper_Fx6ppp"><div class="wrapper_Fx6fff"><svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48">
          <div class="circleIconButton_Fx0ttt discoveryIcon_Fx3mmm" aria-label="Discover" role="treeitem" data-list-item-id="guildsnav___guild-discover-button" tabindex="-1"></div>
        </foreignObject></svg></div></div></span>
      </div>
      <div class="listItem_Fx3ccc">
        <div class="wrapper__Fx4dd overlay__Fx4dd" aria-hidden="true"><span class="item__Fx4dd"></span></div>
        <span><div class="listItemWrapper_Fx6ppp"><div class="wrapper_Fx6fff"><svg class="svg_Fx6fff" role="none" width="48" height="48"><foreignObject x="0" y="0" width="48" height="48">
          <div class="circleIconButton_Fx0ttt" aria-label="Download Apps" role="treeitem" data-list-item-id="guildsnav___app-download-button" tabindex="-1"></div>
        </foreignObject></svg></div></div></span>
      </div>
    </div>
  </div>
  <div class="unreadMentionsIndicatorBottom_Fx3mmm"><div class="bar_Fx4nnn unreadMentionsBar_Fx3mmm unread_Fx4nnn active_Fx4nnn" aria-hidden="true"><span class="text_Fx4nnn">New mentions</span></div></div>
</nav>`;

const dmRow = (id, name) => `
<li class="channel_Fx1uuu container_Fx1uuu" role="listitem"><div class="interactive_Fx2vvv">
  <a class="link_Fx2vvv" aria-label="${name} (direct message)" data-list-item-id="private-channels-uid_9___${id}" href="/channels/@me/${id}">
    <div class="layout_Fx3www"><div class="avatar_Fx3www"></div><div class="content_Fx3www"><div class="name_Fx3www">${name}</div></div></div>
  </a>
  <div class="closeButton_Fx2vvv" aria-label="Close DM" role="button" tabindex="0"></div>
</div></li>`;

const navRow = (key, href, name) => `
<li class="channel_Fx1uuu container_Fx1uuu" role="listitem"><div class="interactive_Fx2vvv">
  <a class="link_Fx2vvv" data-list-item-id="private-channels-uid_9___${key}" href="${href}"><div class="layout_Fx3www"><div class="name_Fx3www">${name}</div></div></a>
</div></li>`;

const privateChannels = () => `
<div class="sidebarList_Fx4xxx sidebarListRounded_Fx4xxx">
  <nav class="privateChannels_Fx5yyy" aria-label="Private channels">
    <div class="searchBar_Fx5yyy"><button class="button_Fx6zzz" type="button">Find or start a conversation</button></div>
    <div class="scroller_Fx5yyy" data-list-id="private-channels-uid_9">
      <ul class="content_Fx7aaa" role="list" aria-label="Direct Messages">
        <div class="friendsButtonContainer_Fx5yyy">${navRow("friends", "/channels/@me", "Friends")}</div>
        ${navRow("messageRequests", "/message-requests", "Message Requests")}
        <div aria-setsize="3" aria-posinset="3">${navRow("nitro", "/store", "Nitro")}</div>
        ${navRow("shop", "/shop", "Shop")}
        <div class="wrapper_Fx8bbb">${navRow("quests", "/quest-home", "Quests")}</div>
        <h2 class="privateChannelsHeaderContainer_Fx5yyy">Direct Messages</h2>
        ${dmRow("100000000000000001", "Sample Friend")}
        ${dmRow("100000000000000002", "Another Friend")}
      </ul>
    </div>
  </nav>
</div>`;

const panels = () => `
<section class="panels_Fx9ccc" aria-label="User status and settings">
  <div class="buttons_Fx0ddd">
    <button role="switch" aria-checked="true" aria-label="Mute" type="button"></button>
    <button role="switch" aria-checked="false" aria-label="Deafen" type="button"></button>
    <button aria-label="User Settings" type="button"></button>
  </div>
</section>`;

const composer = (where) => `
<form class="form_Fx1eee">
  <div class="channelTextArea_Fx2fff">
    <div class="attachButton_Fx2fff" aria-label="More message options" role="button" tabindex="0"></div>
    <div class="textArea_Fx3ggg">
      <div class="placeholder_Fx3ggg" aria-hidden="true">Message ${where}</div>
      <div class="markup_Fx4hhh editor_Fx3ggg" role="textbox" aria-multiline="true" aria-label="Message ${where}" data-slate-editor="true" contenteditable="true"><div data-slate-node="element"><span data-slate-node="text"><span data-slate-leaf="true"><br></span></span></div></div>
    </div>
    <div class="buttons_Fx2fff">
      <div class="container_Fx5iii"><div class="button_Fx2fff" aria-label="Send a gift" aria-haspopup="dialog" role="button" tabindex="0"></div><span class="hiddenVisually_Fx8hhh"></span></div>
      <div class="expression-picker-chat-input-button"><div class="button_Fx2fff" aria-label="Open GIF picker" role="button" tabindex="0"></div></div>
      <div class="buttonContainer_Fx2fff"><div class="emojiButton_Fx2fff" aria-label="Add Emoji" role="button" tabindex="0"></div></div>
      <div class="buttonContainer_Fx2fff app-launcher-entrypoint"><div class="button_Fx6jjj" aria-label="Apps" role="button" tabindex="0"></div></div>
    </div>
  </div>
</form>`;

const header = (label, searchLabel) => `
<section class="container_Fx7kkk themed_Fx7kkk" aria-label="${label}">
  <div class="toolbar_Fx7kkk">
    <div class="iconWrapper_Fx7kkk" role="button" aria-label="Start Voice Call" tabindex="0"></div>
    <div class="iconWrapper_Fx7kkk" role="button" aria-label="Start Video Call" tabindex="0"></div>
    <div class="search_Fx8lll"><div class="searchBar_Fx8lll"><div class="editor_Fx8lll" role="combobox" aria-label="${searchLabel}" aria-expanded="false" contenteditable="true" data-slate-editor="true"></div></div></div>
  </div>
</section>`;

const chat = (where) => `
<main class="chatContent_Fx9mmm" aria-label="${where}">
  <div class="messagesWrapper_Fx9mmm"><ol class="scrollerInner_Fx9mmm" role="list" data-list-id="chat-messages">
    <li class="messageListItem_Fx0nnn" id="chat-messages-1"><div class="message_Fx0nnn" role="article">A sample message.</div></li>
  </ol></div>
  ${composer(where)}
</main>`;

const shell = (left, right) => `
<div class="layers_Fx1ooo"><div class="layer_Fx1ooo baseLayer_Fx1ooo"><div class="container_Fx2ppp"><div class="base_Fx2ppp">
  <div class="bar_Fx3qqq"><div class="trailing_Fx3qqq"><div class="clickable_Fx3qqq" role="button" aria-label="Inbox" tabindex="0"></div></div></div>
  <div class="content_Fx2ppp">
    <div class="sidebar_Fx4rrr" data-collapsed="false">${left}${panels()}</div>
    <div class="page_Fx5sss" data-collapsed="false">${right}</div>
  </div>
</div></div></div></div>`;

const friendsPage = `
<main class="container_Fx6ttt" aria-label="Friends">
  <section class="container_Fx7kkk" role="navigation"><div class="tabBar_Fx6ttt" role="tablist" aria-label="Friends">
    <div class="item_Fx6ttt selected_Fx6ttt" role="tab" aria-selected="true">Online</div>
    <div class="item_Fx6ttt" role="tab" aria-selected="false">All</div>
    <div class="item_Fx6ttt addFriend_Fx6ttt" role="tab" aria-selected="false" aria-label="Add Friend"></div>
  </div></section>
  <div class="tabBody_Fx6ttt">
    <div class="peopleColumn_Fx6ttt" role="tabpanel">
      <div class="searchBar_Fx8uuu"><input class="input_Fx8uuu" role="searchbox" aria-label="Search" type="text"></div>
      <div class="peopleList_Fx6ttt" role="list" data-list-id="people-list"><div class="peopleListItem_Fx9vvv" role="listitem">Sample Friend
        <div class="actions_Fx9vvv"><div class="actionButton_Fx9vvv" aria-label="Message Sample Friend" role="button" tabindex="-1"></div></div></div></div>
    </div>
    <div class="nowPlayingColumn_Fx6ttt">
      <aside class="container_Fx0www refresh-active-now"><h2>Active Now</h2>
        <div class="wrapper_Fx1xxx" role="button" tabindex="0"><header class="header_Fx1xxx">Sample Friend</header>
          <div class="body_Fx1xxx"><section class="section_Fx1xxx"><div class="gameSection_Fx1xxx">Playing a sample game</div></section></div></div>
      </aside>
    </div>
  </div>
</main>`;

const channelRow = (id, name, { unread = false, selected = false, isNew = false } = {}) => `
<li class="containerDefault_Fx2yyy${selected ? " selected_Fx2yyy" : ""}" data-dnd-name="${name}">
  <div class="iconVisibility_Fx2yyy wrapper_Fx3zzz${unread ? " modeUnreadImportant_Fx3zzz" : ""}${selected ? " modeSelected_Fx3zzz" : ""}">
    ${unread ? '<div class="unread_Fx3zzz unreadImportant_Fx3zzz"></div>' : ""}
    <div><a class="link_Fx3zzz" href="/channels/200000000000000001/${id}" role="link" data-list-item-id="channels___${id}" aria-label="${name} (text channel)"${selected ? ' aria-current="page"' : ""}>
      <div class="name_Fx3zzz">${name}</div>${isNew ? '<div class="newBadge_Fx3zzz">NEW</div>' : ""}
    </a></div>
  </div>
</li>`;

const serverSidebar = `
<div class="sidebarList_Fx4xxx sidebarListRounded_Fx4xxx">
  <nav class="container_Fx4aaa" aria-label="Sample Study Group (server)">
    <div class="container_Fx4bbb" data-has-banner="false"><header class="header_Fx4bbb"><div class="guildDropdown_Fx4bbb" role="button" tabindex="0">Sample Study Group</div></header></div>
    <div class="positionedContainer_Fx4ccc">
      <div class="unreadTop_Fx4ccc unread_Fx4ddd container_Fx4ccc"><div class="bar_Fx4nnn unreadBar_Fx4nnn unread_Fx4nnn active_Fx4nnn" aria-hidden="true"><span class="text_Fx4nnn">New unreads</span></div></div>
    </div>
    <div class="scroller_Fx4ccc">
      <ul class="content_Fx4ccc" aria-label="Channels">
        <li><div class="containerDefault_Fx2yyy"><div class="focusTarget_Fx2yyy" role="button" data-list-item-id="channels___upcoming-events-1" aria-label="Events"></div><div>Events</div></div></li>
        <li id="boost-row"><div class="containerDefault_Fx2yyy container_Fx2yyy"><div class="focusTarget_Fx2yyy" role="button" data-list-item-id="channels___skill-trees-1" aria-label="Server Boosts"></div><div>Server Boosts</div></div></li>
        ${channelRow("400000000000000001", "general", { selected: true })}
        ${channelRow("400000000000000002", "homework-help", { unread: true })}
        ${channelRow("400000000000000003", "announcements", { isNew: true })}
        <li class="containerDefault_Fx2yyy"><div class="iconVisibility_Fx2yyy wrapper_Fx3zzz"><div><a class="link_Fx3zzz" href="/channels/200000000000000001/400000000000000004" role="link" data-list-item-id="channels___400000000000000004" aria-label="Study Room (voice channel)"><div class="name_Fx3zzz">Study Room</div></a></div></div></li>
      </ul>
    </div>
  </nav>
</div>`;

const discoverySidebar = `
<div class="sidebarList_Fx4xxx sidebarListRounded_Fx4xxx"><div class="container_Fx5eee"><div class="header_Fx5eee"><h1>Discover</h1></div>
  <nav class="nav_Fx5eee" role="tablist" aria-orientation="vertical"><div class="navItem_Fx5eee selected_Fx5eee" role="tab" aria-selected="true">Servers</div><div class="navItem_Fx5eee" role="tab" aria-selected="false">Apps</div></nav>
</div></div>`;

const pages = {
  friends: shell(servers("home") + privateChannels(), friendsPage),
  dm: shell(servers("home") + privateChannels(), header("Sample Friend", "Search Sample Friend") + chat("@Sample Friend")),
  server: shell(servers("200000000000000001") + serverSidebar, header("Channel header", "Search Sample Study Group") + chat("#general")),
  discovery: shell(servers("") + discoverySidebar, '<section class="container_Fx6fff"><div class="discoverHeader_Fx6fff">Find your community</div><div class="card_Fx6fff">Sample server card</div></section>'),
  shop: shell(servers("home") + privateChannels(), '<div class="shopPageContainer_Fx7ggg"><div class="shopCard_Fx7ggg">Sample item</div></div>'),
};

for (const [name, body] of Object.entries(pages)) writeFileSync(join(here, `${name}.html`), page(body));
console.log("discord fixtures written:", Object.keys(pages).join(", "));
