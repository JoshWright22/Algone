// Hand-built fixtures for logged-in surfaces, written from public selector sources.
// Tests on these prove the machinery, not that the selector matches the live site.
import { mkdirSync, writeFileSync } from "node:fs";

const page = (body) => `<!doctype html><html><head><title>Fixture</title></head><body>${body}</body></html>`;
const out = (site, name, body) => {
  mkdirSync(`tests/fixtures/${site}`, { recursive: true });
  writeFileSync(`tests/fixtures/${site}/${name}.html`, `<!-- hand-built -->\n${page(body)}\n`);
};

out("x", "home", `
<a data-testid="AppTabBar_Explore_Link" href="/explore">Explore</a>
<a data-testid="AppTabBar_DirectMessage_Link" href="/messages">Messages</a>
<main><div data-testid="primaryColumn">
  <div role="tablist"><div role="tab" aria-selected="true">For you</div><div role="tab" aria-selected="false">Following</div></div>
  <div data-testid="tweetTextarea_0" contenteditable="true">What is happening</div>
  <div aria-label="Timeline: Your Home Timeline"><article data-testid="tweet"><div data-testid="tweetText">A post</div></article></div>
</div>
<div data-testid="sidebarColumn">
  <input data-testid="SearchBox_Search_Input">
  <section><div data-testid="trend">Trend</div></section>
  <aside><div data-testid="UserCell">Someone</div></aside>
</div></main>`);

out("instagram", "home", `
<a href="/explore/">Explore</a><a href="/reels/">Reels</a><a href="/direct/inbox/">Messages</a>
<main><div><article><h1>Post caption</h1></article></div></main>`);

out("facebook", "home", `
<div role="search"><input></div>
<div role="navigation"><a href="/watch/">Watch</a><a href="/groups/">Groups</a><a href="/marketplace/">Marketplace</a></div>
<div role="main"><div role="feed"><div><div role="article"><div data-ad-comet-preview="message">Post</div></div></div></div></div>`);

out("linkedin", "feed", `
<input placeholder="Search"><a href="/messaging/">Messaging</a>
<button aria-label="Start a post">Start a post</button>
<main>
<div componentkey="container-update-list_mainFeed-lazy-container"><div data-lazy-mount-id="1"><div data-view-name="feed-commentary">Post</div></div></div>
</main>
<div data-view-name="news-module">LinkedIn News</div>`);

out("threads", "home", `
<a href="/search">Search</a>
<div><div><div data-pressable-container="true"><div dir="auto">Post</div></div></div></div>`);

out("substack", "home", `
<input type="search"><a href="/explore">Explore</a>
<div class="reader2-feed"><a href="/p/x">Post</a></div>`);

// A YouTube player embedded in another page (the 2026 embed player, plus the older overlay names).
out("youtube", "embed", `
<div id="movie_player" class="html5-video-player paused-mode">
  <div class="html5-video-container"><video class="video-stream html5-main-video" muted playsinline></video></div>
  <div class="ytwPlayerTopControlsHost"><a class="ytmVideoInfoVideoTitle" id="title" href="https://www.youtube.com/watch?v=sample01">Sample video title</a>
    <a class="ytmVideoInfoChannelTitle" href="/channel/sample">Sample channel</a></div>
  <div class="ytwPlayerFullscreenActionMenuHost"><div class="fullscreen-watch-next-entrypoint-wrapper">
    <div class="ytmFullscreenRelatedVideosEntryPointViewModelHost" id="more-videos"><button>More videos</button></div></div>
    <div class="watch-on-youtube-button-wrapper"><a class="watch-on-youtube-button" id="watch-on" href="https://www.youtube.com/watch?v=sample01">Watch on YouTube</a></div></div>
  <div class="ytFullscreenVideoRecommendationsHost" id="recs">
    <div class="ytFullscreenVideoRecommendationsRecommendation"><a class="media-item-thumbnail-container" href="https://www.youtube.com/watch?v=other01">Other video one</a></div>
    <div class="ytFullscreenVideoRecommendationsRecommendation"><a class="media-item-thumbnail-container" href="https://www.youtube.com/watch?v=other02">Other video two</a></div></div>
  <div class="ytp-pause-overlay ytp-scroll-min" id="pause-overlay"><div class="ytp-suggestion-set"><a class="ytp-suggestion-link" href="https://www.youtube.com/watch?v=other03">Other video three</a></div></div>
  <div class="ytp-endscreen-content" id="endscreen"><a class="ytp-videowall-still" href="https://www.youtube.com/watch?v=other04">Other video four</a></div>
  <button class="ytp-play-button" id="play">Play</button>
</div>`);

// Instagram's Following feed (/?variant=following): the people you follow, newest first.
out("instagram", "following", `
<a href="/explore/">Explore</a><a href="/reels/">Reels</a><a href="/direct/inbox/">Messages</a>
<main><div role="tablist"><a href="/?variant=home" id="for-you">For you</a><a href="/?variant=following" id="following-tab" aria-selected="true">Following</a></div>
<div><article id="post1"><header><a role="link" href="/sample_friend/">sample_friend</a></header><h1>A post from someone followed</h1><a href="/p/AAAA/">Open</a></article>
<article id="post2"><header><a role="link" href="/sample_friend2/">sample_friend2</a></header><h1>Another followed post</h1><a href="/p/BBBB/">Open</a></article></div>
<section><a href="/explore/people/">Suggested for you</a></section></main>`);

// A live Twitch channel about to raid another channel.
out("twitch", "channel-raid", `
<nav data-a-target="top-nav-container"><a data-a-target="home-link" href="/">Home</a><a data-a-target="following-link" href="/directory/following">Following</a>
<input data-a-target="tray-search-input" type="search"></nav>
<main><div data-a-target="video-player"><video muted playsinline></video></div>
<h1 id="channel-name">Sample channel</h1>
<div data-test-selector="raid-banner" id="raid-banner">Raiding another channel in 10 seconds</div>
<a id="other-link" href="/samplethird">A channel the user picks</a>
<section data-test-selector="chat-room-component-layout"><div data-a-target="chat-input" contenteditable="true">Chat</div></section>
<button data-a-target="follow-button">Follow</button></main>`);

// A Kick channel about to host another channel.
out("kick", "channel-host", `
<nav><input data-testid="search" type="search"><a data-testid="sidebar-following" href="/following">Following</a></nav>
<main><div id="video-player"><video muted playsinline></video></div>
<div data-testid="host-banner" id="host-banner">Hosting another channel</div>
<a id="other-link" href="/samplethird">A channel the user picks</a>
<div id="channel-chatroom"><div data-testid="chat-input" contenteditable="true">Chat</div></div></main>`);

console.log("hand-built fixtures written");
