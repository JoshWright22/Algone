import { describe, expect, it } from "vitest";
import { decideUrl, MODES, type PcMode } from "../src/index";

/**
 * Attacks on the PC-mode URL policy. Josh's test (12/08): feeds, recommendations, Shorts/Reels,
 * trending and For You must be unreachable; search, direct links, subscriptions, DMs/chat,
 * comments and his own uploads must stay reachable.
 *
 * Each row: [url, expected, why]. "block" rows are attacks; "allow" rows are pages the attack
 * fixes must not break. Redirectors (google.com/url, t.co, out.reddit.com, l.facebook.com) stay
 * allowed in Money on purpose: the extension checks every main-frame load, so the redirect
 * target is decided on its own when it loads.
 */
type Row = [url: string, expected: "block" | "allow", why: string];

const decide = (mode: PcMode, url: string) => (decideUrl(url, { mode }, MODES).block ? "block" : "allow");

function table(mode: PcMode, rows: Row[]) {
  it.each(rows)(`${mode}: %s -> %s (%s)`, (url, expected) => {
    expect(decide(mode, url)).toBe(expected);
  });
}

const MONEY_HOST_TRICKS: Row[] = [
  ["https://WWW.TWITCH.TV/", "block", "upper-case host"],
  ["https://www.twitch.tv./", "block", "trailing dot"],
  ["https://twitch.tv:443/somestreamer", "block", "explicit port"],
  ["https://twitch.tv:8080/", "block", "odd port"],
  ["https://user@twitch.tv/", "block", "userinfo"],
  ["https://user:pass@www.twitch.tv/directory", "block", "userinfo with password"],
  ["https://google.com@twitch.tv/", "block", "userinfo that looks like a host"],
  ["http://twitch.tv/", "block", "plain http"],
  ["https://m.twitch.tv/", "block", "mobile subdomain"],
  ["https://clips.twitch.tv/SomeClip", "block", "clips subdomain"],
  ["https://vm.tiktok.com/ZM123/", "block", "TikTok short link"],
  ["https://www.tiktok.com/@someone/video/1", "block", "TikTok video"],
  ["https://mobile.twitter.com/home", "block", "old mobile X"],
  ["https://www.instagram.com/reels/", "block", "Reels"],
  ["https://www.instagram.com/direct/inbox/", "block", "Instagram is fully off in Money (open question for Josh)"],
  ["https://m.facebook.com/", "block", "mobile Facebook"],
  ["https://www.facebook.com/watch", "block", "Facebook Watch"],
  ["https://store.steampowered.com/app/1/", "block", "Steam store"],
  ["https://twitch.tv.evil.example/", "allow", "a different site; Money allows unknown sites"],
];

const MONEY_REDDIT: Row[] = [
  ["https://www.reddit.com/", "block", "front page"],
  ["https://reddit.com/", "block", "bare host"],
  ["https://www.reddit.com/?feed=home", "block", "home feed query"],
  ["https://www.reddit.com/best/", "block", "best"],
  ["https://www.reddit.com/hot/", "block", "hot"],
  ["https://www.reddit.com/new/", "block", "new"],
  ["https://www.reddit.com/top/?t=day", "block", "top"],
  ["https://www.reddit.com/rising/", "block", "rising"],
  ["https://old.reddit.com/", "block", "old front page"],
  ["https://new.reddit.com/r/all/", "block", "new. host"],
  ["https://np.reddit.com/r/popular", "block", "np. host"],
  ["https://sh.reddit.com/", "block", "sh. host"],
  ["https://i.reddit.com/r/all", "block", "i. host"],
  ["https://m.reddit.com/r/popular/", "block", "m. host"],
  ["https://amp.reddit.com/r/all", "block", "amp. host"],
  ["https://www.reddit.com/r/all/", "block", "r/all"],
  ["https://www.reddit.com/r/All/top/?t=day", "block", "r/All, any case"],
  ["https://www.reddit.com/r/all.json", "block", "r/all as JSON"],
  ["https://www.reddit.com/r/popular+all", "block", "combined subreddits"],
  ["https://www.reddit.com/r/rust+programming/", "block", "multi-subreddit listing"],
  ["https://www.reddit.com/user/someone/m/mymulti/", "block", "multireddit"],
  ["https://www.reddit.com/u/someone/m/mymulti", "block", "multireddit via /u/"],
  ["https://www.reddit.com/me/m/mymulti", "block", "own multireddit"],
  ["https://www.reddit.com/domain/github.com/", "block", "domain listing"],
  ["https://www.reddit.com/comments/", "block", "comments listing without an id"],
  ["https://old.reddit.com/r/all/comments/", "block", "r/all comments listing"],
  ["https://www.reddit.com/r/rust/comments/", "block", "subreddit comments listing"],
  ["https://www.reddit.com/r/rust/", "block", "subreddit listing"],
  ["https://www.reddit.com/r/rust/new/", "block", "subreddit new"],
  ["https://www.reddit.com/explore/", "block", "explore"],
  ["https://www.reddit.com/t/gaming/", "block", "topic page"],
  ["https://www.reddit.com/subreddits/popular", "block", "subreddit directory"],
  ["https://www.reddit.com/r%2Fall", "block", "encoded slash"],
  ["https://www.reddit.com//r/all", "block", "double slash"],
  ["https://www.reddit.com/r/rust/comments/abc/../../", "block", "dot segments resolve to the listing"],
  ["https://www.reddit.com/r/rust/comments/abc/%2e%2e/%2e%2e/%2e%2e/%2e%2e/r/all", "block", "encoded dot segments"],
  ["https://www.reddit.com/user/someone/", "block", "someone's profile feed"],
  ["https://www.reddit.com/user/someone/submitted", "block", "someone's posts"],
  ["https://www.redditmedia.com/r/all", "block", "embed host opened as a page"],
];

const MONEY_YOUTUBE: Row[] = [
  ["https://www.youtube.com/shorts/abc", "block", "Shorts"],
  ["https://www.youtube.com/Shorts/abc", "block", "Shorts, any case"],
  ["https://www.youtube.com/shorts", "block", "Shorts root"],
  ["https://m.youtube.com/shorts/abc", "block", "mobile Shorts"],
  ["https://www.youtube.com/feed/trending", "block", "trending"],
  ["https://www.youtube.com/feed/explore", "block", "explore"],
  ["https://m.youtube.com/feed/trending", "block", "mobile trending"],
  ["https://www.youtube.com/feed/storefront", "block", "movies store"],
  ["https://www.youtube.com/gaming", "block", "gaming hub"],
  ["https://www.youtube.com/podcasts", "block", "podcasts hub"],
  ["https://www.youtube.com/hashtag/rust", "block", "hashtag feed"],
  ["https://www.youtube.com/source/abc/shorts", "block", "Shorts using a sound"],
  ["https://www.youtube.com/@someone/shorts", "block", "channel Shorts tab"],
  ["https://www.youtube.com/channel/UC123/shorts", "block", "channel Shorts tab by id"],
  ["https://www.youtube.com/c/someone/shorts", "block", "channel Shorts tab, /c/"],
  ["https://www.youtube.com/user/someone/shorts", "block", "channel Shorts tab, /user/"],
  ["https://music.youtube.com/", "block", "Music home feed"],
  ["https://music.youtube.com/explore", "block", "Music explore"],
  ["https://music.youtube.com/browse/FEmusic_explore", "block", "Music explore by id"],
  ["https://www.youtubekids.com/", "block", "YouTube Kids"],
  ["https://tv.youtube.com/", "block", "YouTube TV"],
  ["https://www.youtube-nocookie.com/", "block", "no-cookie host outside an embed"],
];

const MONEY_PROXIES: Row[] = [
  ["https://yewtu.be/feed/popular", "block", "Invidious"],
  ["https://inv.nadeko.net/watch?v=abc", "block", "Invidious watch"],
  ["https://piped.video/trending", "block", "Piped"],
  ["https://safereddit.com/r/all", "block", "Redlib"],
  ["https://redlib.catsarch.com/r/popular", "block", "Redlib"],
  ["https://libreddit.kavin.rocks/", "block", "Libreddit"],
  ["https://teddit.net/", "block", "Teddit"],
  ["https://nitter.net/someone", "block", "Nitter"],
  ["https://xcancel.com/someone", "block", "Nitter"],
  ["https://proxitok.pabloferreiro.es/trending", "block", "ProxiTok"],
  ["https://urlebird.com/", "block", "TikTok viewer"],
  ["https://farside.link/invidious", "block", "redirects to a random front end"],
  ["https://www-twitch-tv.translate.goog/?_x_tr_sl=auto", "block", "Google Translate proxy"],
  ["https://www-reddit-com.translate.goog/r/all", "block", "Google Translate proxy"],
  ["https://hckrnews.com/", "block", "HN front-page mirror"],
];

const MONEY_HN_DISCORD_OTHER: Row[] = [
  ["https://news.ycombinator.com/", "block", "front page"],
  ["https://news.ycombinator.com/news?p=2", "block", "front page, page 2"],
  ["https://news.ycombinator.com/newest", "block", "newest"],
  ["https://news.ycombinator.com/front", "block", "past front pages"],
  ["https://news.ycombinator.com/best", "block", "best"],
  ["https://news.ycombinator.com/ask", "block", "Ask HN listing"],
  ["https://news.ycombinator.com/show", "block", "Show HN listing"],
  ["https://news.ycombinator.com/active", "block", "active"],
  ["https://news.ycombinator.com/from?site=github.com", "block", "site listing"],
  ["https://news.ycombinator.com/submitted?id=someone", "block", "someone's stories"],
  ["https://discord.com/discovery", "block", "Discover"],
  ["https://discord.com/discovery/servers", "block", "Discover servers"],
  ["https://discord.com/Discovery/", "block", "Discover, any case"],
  ["https://discord.com/guild-discovery", "block", "old Discover path"],
  ["https://discord.com/servers", "block", "public server directory"],
  ["https://discord.com/servers/gaming", "block", "public server directory"],
  ["https://discord.com/store", "block", "store"],
  ["https://discord.com/store/skus/1", "block", "store item"],
  ["https://discord.com/shop", "block", "shop"],
  ["https://discord.com/quest-home", "block", "quests"],
  ["https://discord.com/quests/123", "block", "a quest"],
  ["https://discord.com/nitro", "block", "Nitro upsell"],
  ["https://discord.com/activities", "block", "games in Discord"],
  ["https://canary.discord.com/discovery", "block", "canary build"],
  ["https://ptb.discord.com/shop", "block", "PTB build"],
  ["https://www.linkedin.com/", "block", "LinkedIn home is the feed"],
  ["https://www.linkedin.com/feed/", "block", "LinkedIn feed"],
  ["https://www.linkedin.com/mynetwork/", "block", "people-you-may-know"],
  ["https://www.linkedin.com/mynetwork/grow/", "block", "people-you-may-know"],
  ["https://github.com/trending", "block", "GitHub trending"],
  ["https://github.com/trending/rust?since=daily", "block", "GitHub trending"],
  ["https://github.com/explore", "block", "GitHub explore"],
  ["https://news.google.com/", "block", "Google News For you"],
  ["https://www.msn.com/en-us/feed", "block", "MSN feed"],
  ["https://www.pinterest.com/", "block", "Pinterest home feed"],
  ["https://www.pinterest.co.uk/", "block", "Pinterest country host"],
];

const MONEY_ALLOW: Row[] = [
  // YouTube: search, watch, channels, subscriptions, his own uploads.
  ["https://www.youtube.com/", "allow", "home loads; Algone hides its feed in strict modes"],
  ["https://www.youtube.com/results?search_query=rust", "allow", "search"],
  ["https://www.youtube.com/results?search_query=rust&sp=EgIQAQ%3D%3D", "allow", "search with a filter"],
  ["https://www.youtube.com/watch?v=abc", "allow", "watch"],
  ["https://www.youtube.com/watch?v=abc&pp=ygUFcnVzdA%3D%3D", "allow", "a Short opened as a watch page: one direct video, no swipe feed"],
  ["https://www.youtube.com/watch?v=abc&list=PLabc", "allow", "watch in a chosen playlist"],
  ["https://www.youtube.com/playlist?list=WL", "allow", "Watch Later"],
  ["https://www.youtube.com/playlist?list=LL", "allow", "Liked videos"],
  ["https://www.youtube.com/playlist?list=PLabc", "allow", "a playlist"],
  ["https://www.youtube.com/@someone", "allow", "channel home"],
  ["https://www.youtube.com/@someone/featured", "allow", "channel home tab"],
  ["https://www.youtube.com/@someone/videos", "allow", "channel videos"],
  ["https://www.youtube.com/@someone/streams", "allow", "channel streams"],
  ["https://www.youtube.com/@someone/community", "allow", "channel posts"],
  ["https://www.youtube.com/channel/UC123", "allow", "channel by id"],
  ["https://www.youtube.com/channel/UC123/videos", "allow", "channel videos by id"],
  ["https://www.youtube.com/c/someone", "allow", "legacy /c/ channel"],
  ["https://www.youtube.com/user/someone/videos", "allow", "legacy /user/ channel"],
  ["https://www.youtube.com/feed/subscriptions", "allow", "subscriptions"],
  ["https://www.youtube.com/feed/channels", "allow", "subscribed channels list"],
  ["https://www.youtube.com/feed/history", "allow", "history"],
  ["https://www.youtube.com/feed/playlists", "allow", "his playlists"],
  ["https://www.youtube.com/feed/you", "allow", "You page"],
  ["https://www.youtube.com/embed/abc", "allow", "embed"],
  ["https://www.youtube.com/live/abc", "allow", "a live stream by link"],
  ["https://www.youtube.com/clip/abc", "allow", "a clip by link"],
  ["https://www.youtube.com/post/abc", "allow", "a post by link"],
  ["https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com", "allow", "outbound link"],
  ["https://www.youtube.com/attribution_link?u=%2Fwatch%3Fv%3Dabc", "allow", "old share link; target checked"],
  ["https://www.youtube.com/upload", "allow", "upload goes to Studio"],
  ["https://www.youtube.com/account", "allow", "account"],
  ["https://www.youtube.com/account/notifications", "allow", "account settings"],
  ["https://m.youtube.com/feed/subscriptions", "allow", "mobile subscriptions"],
  ["https://m.youtube.com/results?search_query=a", "allow", "mobile search"],
  ["https://studio.youtube.com/", "allow", "Studio"],
  ["https://studio.youtube.com/channel/UC123/videos/upload", "allow", "his uploads"],
  ["https://studio.youtube.com/video/abc/edit", "allow", "edit his video"],
  ["https://studio.youtube.com/channel/UC123/comments/inbox", "allow", "comments on his videos"],
  ["https://accounts.youtube.com/accounts/SetSID", "allow", "Google sign-in hop"],
  ["https://consent.youtube.com/m?continue=x", "allow", "cookie consent"],
  ["https://youtu.be/abc", "allow", "short link"],
  ["https://www.youtube-nocookie.com/embed/abc", "allow", "privacy embed"],
  ["https://music.youtube.com/search?q=lofi", "allow", "Music search"],
  ["https://music.youtube.com/watch?v=abc", "allow", "Music play"],
  ["https://music.youtube.com/playlist?list=PLabc", "allow", "Music playlist"],
  ["https://music.youtube.com/library/playlists", "allow", "Music library"],
  ["https://music.youtube.com/browse/MPREb_abc", "allow", "an album"],
  ["https://music.youtube.com/channel/UC123", "allow", "an artist"],
  // Reddit: threads, search, inbox, chat, posting.
  ["https://www.reddit.com/r/rust/comments/abc/title/", "allow", "thread"],
  ["https://www.reddit.com/r/rust/comments/abc/title/def/", "allow", "comment permalink"],
  ["https://www.reddit.com/comments/abc", "allow", "thread by id"],
  ["https://www.reddit.com/r/all/comments/abc/title/", "allow", "a thread reached through r/all is still one thread"],
  ["https://old.reddit.com/r/rust/comments/abc/", "allow", "old thread"],
  ["https://i.reddit.com/r/rust/comments/abc", "allow", "i. thread"],
  ["https://np.reddit.com/r/rust/comments/abc/x", "allow", "np. thread"],
  ["https://amp.reddit.com/r/rust/comments/abc/x", "allow", "amp. thread"],
  ["https://m.reddit.com/r/rust/comments/abc/x", "allow", "m. thread"],
  ["https://sh.reddit.com/r/rust/comments/abc/x", "allow", "sh. thread"],
  ["https://www.reddit.com/r/rust/s/AbC123", "allow", "share link"],
  ["https://www.reddit.com/r/rust/duplicates/abc/title", "allow", "other discussions of one post"],
  ["https://www.reddit.com/search/?q=borrow", "allow", "search"],
  ["https://www.reddit.com/search?q=x&type=comment", "allow", "comment search"],
  ["https://www.reddit.com/r/rust/search/?q=x", "allow", "subreddit search"],
  ["https://www.reddit.com/r/rust/wiki/index", "allow", "wiki"],
  ["https://www.reddit.com/r/rust/about", "allow", "about"],
  ["https://www.reddit.com/message/inbox", "allow", "inbox"],
  ["https://old.reddit.com/message/unread", "allow", "old inbox"],
  ["https://www.reddit.com/chat", "allow", "chat"],
  ["https://chat.reddit.com/", "allow", "chat host"],
  ["https://chat.reddit.com/room/!abc:reddit.com", "allow", "chat room"],
  ["https://www.reddit.com/notifications", "allow", "notifications"],
  ["https://www.reddit.com/settings/", "allow", "settings"],
  ["https://www.reddit.com/submit", "allow", "post"],
  ["https://www.reddit.com/r/rust/submit", "allow", "post to a subreddit"],
  ["https://www.reddit.com/user/me", "allow", "own profile redirect"],
  ["https://www.reddit.com/user/me/saved", "allow", "saved posts"],
  ["https://www.reddit.com/u/me", "allow", "own profile redirect"],
  ["https://www.reddit.com/user/someone/saved", "allow", "saved posts by name"],
  ["https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fx.png", "allow", "image viewer"],
  ["https://www.reddit.com/gallery/abc", "allow", "gallery"],
  ["https://www.reddit.com/login/", "allow", "login"],
  ["https://redd.it/abc", "allow", "short link"],
  ["https://i.redd.it/x.png", "allow", "image"],
  ["https://v.redd.it/x", "allow", "video"],
  ["https://out.reddit.com/t3_abc?url=https%3A%2F%2Fexample.com", "allow", "outbound link; target checked"],
  // Hacker News: items, comments, his own threads.
  ["https://news.ycombinator.com/item?id=1", "allow", "item"],
  ["https://news.ycombinator.com/user?id=someone", "allow", "profile"],
  ["https://news.ycombinator.com/threads?id=someone", "allow", "his comments and replies"],
  ["https://news.ycombinator.com/reply?id=1", "allow", "reply form"],
  ["https://news.ycombinator.com/comment", "allow", "comment form target"],
  ["https://news.ycombinator.com/vote?id=1&how=up", "allow", "vote"],
  ["https://news.ycombinator.com/login", "allow", "login"],
  ["https://news.ycombinator.com/submit", "allow", "submit"],
  ["https://news.ycombinator.com/hnsearch?q=x", "allow", "search"],
  ["https://hn.algolia.com/?q=x", "allow", "HN search"],
  // Discord: DMs, servers, invites, developer portal.
  ["https://discord.com/channels/@me", "allow", "DMs"],
  ["https://discord.com/channels/@me/123", "allow", "a DM"],
  ["https://discord.com/channels/1/2", "allow", "a server channel"],
  ["https://discord.com/app", "allow", "app entry"],
  ["https://discord.com/login", "allow", "login"],
  ["https://discord.com/invite/abc", "allow", "invite"],
  ["https://discord.gg/abc", "allow", "invite short link"],
  ["https://discord.com/developers/applications", "allow", "developer portal"],
  ["https://canary.discord.com/channels/@me", "allow", "canary DMs"],
  // Redirectors: the target is decided when it loads.
  ["https://www.google.com/url?q=https://www.twitch.tv/", "allow", "redirector; twitch is blocked on arrival"],
  ["https://t.co/abc", "allow", "redirector"],
  ["https://href.li/?https://twitch.tv", "allow", "redirector"],
  ["https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com", "allow", "redirector"],
  ["https://l.instagram.com/?u=https%3A%2F%2Fexample.com", "allow", "redirector"],
  // Work.
  ["https://accounts.google.com/signin", "allow", "Google login"],
  ["https://mail.google.com/mail/u/0/", "allow", "mail"],
  ["https://docs.google.com/document/d/abc/edit", "allow", "docs"],
  ["https://github.com/", "allow", "GitHub dashboard"],
  ["https://github.com/JoshWright22/Algone", "allow", "a repo"],
  ["https://github.com/search?q=x", "allow", "GitHub search"],
  ["https://github.com/topics/rust", "allow", "topic directory"],
  ["https://docs.python.org/3/", "allow", "docs"],
  ["https://developer.mozilla.org/en-US/docs/Web", "allow", "docs"],
  ["https://stackoverflow.com/questions/1/x", "allow", "Q&A"],
  ["http://localhost:5173/", "allow", "local dev"],
  ["http://127.0.0.1:8080/", "allow", "local dev"],
  ["https://www.linkedin.com/messaging/", "allow", "LinkedIn messages"],
  ["https://www.linkedin.com/in/someone/", "allow", "a profile"],
  ["https://www.linkedin.com/jobs/", "allow", "jobs"],
  ["https://www.linkedin.com/mynetwork/invitation-manager/", "allow", "invitations"],
  ["https://www.messenger.com/", "allow", "Messenger chat"],
  ["https://www.pinterest.com/pin/1/", "allow", "a pin"],
  ["https://www.pinterest.com/search/pins/?q=x", "allow", "Pinterest search"],
  ["https://web.archive.org/web/2020/https://docs.python.org/3/", "allow", "archived docs"],
  // Not on the web: never blocked. data: top-level loads are refused by Firefox; blob: needs an allowed page.
  ["data:text/html,<script>location='https://twitch.tv'</script>", "allow", "the script's navigation is checked"],
  ["blob:https://www.youtube.com/abc", "allow", "made by an allowed page"],
];

const DRAW_BLOCK: Row[] = [
  ["https://www.twitch.tv./", "block", "trailing dot"],
  ["https://user@WWW.TWITCH.TV:443/", "block", "userinfo, case, port"],
  ["https://www.youtube.com/watch?v=abc", "block", "YouTube"],
  ["https://www.youtube-nocookie.com/embed/abc", "block", "no-cookie embed as a page"],
  ["https://music.youtube.com/", "block", "YouTube Music"],
  ["https://studio.youtube.com/", "block", "Studio is for Money"],
  ["https://www.reddit.com/r/learnart/comments/x/", "block", "Reddit"],
  ["https://github.com/", "block", "GitHub"],
  ["https://www.google.com/", "block", "Google home"],
  ["https://news.google.com/", "block", "Google News"],
  ["https://news.google.com/search?q=x", "block", "Google News search"],
  ["https://mail.google.com/", "block", "mail"],
  ["https://www-pinterest-com.translate.goog/", "block", "Translate proxy"],
  ["https://web.archive.org/web/2020/https://www.youtube.com/", "block", "Wayback"],
  ["https://yewtu.be/", "block", "Invidious"],
  ["https://safereddit.com/r/all", "block", "Redlib"],
  ["https://t.co/abc", "block", "redirectors fail closed in Draw"],
  ["https://www.pinterest.com/", "block", "home feed"],
  ["https://www.pinterest.com/today/", "block", "Today"],
  ["https://www.pinterest.com/ideas/drawing/123/", "block", "Ideas feed"],
  ["https://www.pinterest.com/explore/drawing/", "block", "Explore feed (two segments, like a board)"],
  ["https://www.pinterest.co.uk/search/pins/?q=x", "block", "country host fails closed"],
  ["https://discord.com/discovery", "block", "Discover"],
  ["https://discord.com/servers", "block", "server directory"],
  ["https://discord.com/shop", "block", "shop"],
  ["https://www.artstation.com/", "block", "ArtStation home feed"],
  ["https://www.bing.com/", "block", "Bing home news"],
  ["https://www.bing.com/news", "block", "Bing News"],
  ["https://www.bing.com/videos/search?q=x", "block", "Bing videos"],
  ["https://151.101.1.1/", "block", "IP literal"],
  ["http://[::1]/", "block", "IPv6 loopback is not on the list"],
  ["http://localhost.evil.example/", "block", "localhost lookalike"],
  ["http://127.0.0.1.nip.io/", "block", "loopback DNS trick"],
  ["https://google.com.evil.example/search", "block", "google lookalike"],
  ["https://accounts.google.com.evil.example/", "block", "login lookalike"],
  ["https://xn--pnterest-o0g.com/", "block", "IDN lookalike of pinterest"],
];

const DRAW_ALLOW: Row[] = [
  ["https://line-of-action.com/practice-tools/figure-drawing", "allow", "reference tool"],
  ["https://www.google.com/search?q=hand&tbm=isch", "allow", "image search"],
  ["https://www.google.com/search?q=hand&udm=2", "allow", "image search, new parameter"],
  ["https://www.google.com/imghp", "allow", "image search home"],
  ["https://www.google.com/imgres?imgurl=x", "allow", "image result"],
  ["https://www.google.com/url?q=https://www.artstation.com/", "allow", "result redirect; target checked"],
  ["https://www.pinterest.com/search/pins/?q=gesture", "allow", "Pinterest search"],
  ["https://www.pinterest.com/pin/1/", "allow", "a pin"],
  ["https://www.pinterest.com/someone/figure-refs/", "allow", "a board"],
  ["https://pin.it/abc", "allow", "pin short link"],
  ["https://i.pinimg.com/originals/x.jpg", "allow", "full-size pin image"],
  ["https://WWW.PINTEREST.COM./search/pins/?q=x", "allow", "case and trailing dot"],
  ["https://user@www.pinterest.com/pin/1/", "allow", "userinfo"],
  ["https://www.artstation.com/artwork/abc", "allow", "artwork"],
  ["https://www.artstation.com/someartist", "allow", "portfolio"],
  ["https://cdna.artstation.com/p/assets/images/images/000/001/large/x.jpg", "allow", "full-size artwork image"],
  ["https://unsplash.com/s/photos/hands", "allow", "photo search"],
  ["https://images.unsplash.com/photo-1", "allow", "photo"],
  ["https://upload.wikimedia.org/wikipedia/commons/a/a1/x.jpg", "allow", "image"],
  ["https://en.wikipedia.org/wiki/Anatomy", "allow", "article"],
  ["https://accounts.google.com/signin", "allow", "Google login"],
  ["https://discord.com/channels/@me", "allow", "DMs"],
  ["https://duckduckgo.com/?q=x&iax=images", "allow", "search"],
  ["https://www.bing.com/images/search?q=x", "allow", "image search"],
  ["https://www.bing.com/search?q=x", "allow", "search"],
  ["http://localhost:3000/", "allow", "local tool"],
  ["http://127.0.0.1:8080/", "allow", "local tool"],
  ["https://proko.com:443/x", "allow", "lessons, explicit port"],
];

describe("PC mode attacks: Money", () => {
  describe("host tricks", () => table("money", MONEY_HOST_TRICKS));
  describe("Reddit", () => table("money", MONEY_REDDIT));
  describe("YouTube", () => table("money", MONEY_YOUTUBE));
  describe("front ends and proxies", () => table("money", MONEY_PROXIES));
  describe("HN, Discord and the rest", () => table("money", MONEY_HN_DISCORD_OTHER));
  describe("must stay reachable", () => table("money", MONEY_ALLOW));
});

describe("PC mode attacks: Draw", () => {
  describe("blocked", () => table("draw", DRAW_BLOCK));
  describe("must stay reachable", () => table("draw", DRAW_ALLOW));
});

describe("Fun mode ignores every attack", () => {
  it("blocks none of the Money attacks", () => {
    const rows = [...MONEY_REDDIT, ...MONEY_YOUTUBE, ...MONEY_PROXIES, ...MONEY_HN_DISCORD_OTHER];
    for (const [url] of rows) expect(decide("fun", url)).toBe("allow");
  });
});

/**
 * Gaps modes.json cannot close: each needs the pcMode.ts patch in the adversarial report
 * (unwrap wrappers, strip every trailing dot, decode the path, match "?key=glob").
 * `it.fails` passes while the gap is open; when the patch lands these start failing, so turn them into `it`.
 */
describe("gaps that need pcMode.ts", () => {
  const gaps: [PcMode, string, "block" | "allow", string][] = [
    ["money", "view-source:https://www.twitch.tv/", "block", "view-source wrapper is not unwrapped"],
    ["money", "about:reader?url=https://www.reddit.com/r/all/", "block", "Reader View wrapper is not unwrapped"],
    ["money", "https://web.archive.org/web/2020/https://www.twitch.tv/", "block", "Wayback snapshot is not unwrapped"],
    ["money", "https://web.archive.org/web/2024*/reddit.com/r/all", "block", "Wayback without a scheme"],
    ["money", "https://docs-python-org.translate.goog/3/?_x_tr_sl=auto", "allow", "Translate proxy of a work site (blocked wholesale until unwrapped)"],
    ["money", "https://twitch.tv../", "block", "only one trailing dot is stripped"],
    ["money", "https://discord.com/%64iscovery", "block", "percent-encoded path is not decoded"],
    ["money", "https://www.linkedin.com/%66eed/", "block", "percent-encoded path is not decoded"],
    ["money", "https://www.youtube.com/watch?v=abc&list=RDabc", "block", "Mix (algorithmic queue) needs query matching"],
    ["money", "https://www.youtube.com/playlist?list=RDabc", "block", "Mix as a playlist needs query matching"],
    ["money", "https://music.youtube.com/watch?v=abc&list=RDAMVMabc", "block", "Music radio needs query matching"],
    ["draw", "view-source:https://www.youtube.com/", "block", "view-source wrapper is not unwrapped"],
    ["draw", "https://discord.com/%64iscovery", "block", "percent-encoded path is not decoded"],
  ];
  for (const [mode, url, expected, why] of gaps) {
    it.fails(`${mode}: ${url} -> ${expected} (${why})`, () => {
      expect(decide(mode, url)).toBe(expected);
    });
  }
});
