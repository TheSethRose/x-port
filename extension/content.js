// X-Port content script. Reads the drawn page and nothing else.
// No page changes, no navigation, no background requests. State lives in this script.

(function () {
  'use strict';

  var host = location.hostname;
  if (host !== 'x.com' && host !== 'www.x.com') return;

  var P = globalThis.XPortParse;
  if (!P) return;

  var DM_RE = /^\/(messages|i\/chat)(\/|$)/;
  var FLUSH_MS = 5000;
  var DEBOUNCE_MS = 400;
  var TREND_DEDUPE_S = 30 * 60;
  var SEEN_TTL_MS = 30 * 60 * 1000;
  var SEEN_MAX = 8000;

  // Every ingest carries the extension version. The host uses it to decide which rows may sync.
  var VERSION = (function () {
    try {
      return chrome.runtime.getManifest().version;
    } catch (e) {
      return null;
    }
  })();

  // The side panel pings the page to learn whether this tab still has a live script. A tab opened
  // before the extension was reloaded has none, and nothing there is saved until it is refreshed.
  // This answers only: no page reads, no page writes. Registered everywhere, DM pages included.
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.type !== 'xport-ping') return;
      sendResponse({ ok: true, v: VERSION });
    });
  } catch (e) {}

  var SEL = {
    tweet: 'article[data-testid="tweet"]',
    text: '[data-testid="tweetText"]',
    userName: '[data-testid="User-Name"]',
    verified: '[data-testid="icon-verified"]',
    lock: '[data-testid="icon-lock"]',
    cut: '[data-testid="tweet-text-show-more-link"]',
    photo: '[data-testid="tweetPhoto"]',
    video: '[data-testid="videoPlayer"]',
    gif: '[aria-label="GIF"]',
    social: '[data-testid="socialContext"]',
    group: '[role="group"][aria-label]',
    trend: '[data-testid="trend"]',
    profileName: '[data-testid="UserName"]',
    bio: '[data-testid="UserDescription"]',
    newTweet: '[data-testid="SideNav_NewTweet_Button"]',
    selectedTab: '[role="tab"][aria-selected="true"]'
  };

  var queue = { posts: [], trends: [], authors: [] };
  var health = {};
  var seen = new Map();
  var trendsSent = new Map();
  var drawnIds = new Set();
  var skippedSeen = new WeakSet();
  var failedSeen = new WeakSet();
  var observed = new WeakSet();
  var replyCache = new WeakMap();

  var scanTimer = 0;
  var lastHref = location.href;
  var authorSentFor = null;
  var mainSeenFor = null;
  var themeJson = '';

  function now() {
    return Math.floor(Date.now() / 1000);
  }

  function onDm() {
    return DM_RE.test(location.pathname);
  }

  function alive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function send(msg) {
    try {
      if (!alive()) return;
      var p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      // Extension context invalidated. Nothing to do.
    }
  }

  function bump(surface, field) {
    var row = health[surface];
    if (!row) row = health[surface] = { surface: surface, drawn: 0, saved: 0, skipped: 0, failed: 0 };
    row[field] += 1;
  }

  // ---- page context -------------------------------------------------------

  function homeTab() {
    var el = document.querySelector(SEL.selectedTab);
    if (!el) return null;
    var t = (el.innerText || el.textContent || '').split('\n')[0].trim();
    return t || null;
  }

  var ranking = { window: null, metric: null };

  // The set of background colours drawn in a button, as one string. Buttons differ in how many
  // elements they hold (icons), so each colour counts once.
  function fillsOf(button) {
    var seen = {};
    seen[getComputedStyle(button).backgroundColor] = 1;
    var nodes = button.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) seen[getComputedStyle(nodes[i]).backgroundColor] = 1;
    return Object.keys(seen).sort().join('|');
  }

  // The top posts page keeps its filters out of the URL and marks the selected one only by
  // colour, so the selected window and metric are the buttons drawn unlike their neighbours.
  function rankingOf() {
    var groups = { window: [], metric: [] };
    var country = null;
    var buttons = document.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      var part = P.rankingPart(b.textContent);
      // The country picker keeps its whole list in the page, not drawn. Only drawn buttons count.
      if (!part || !b.getClientRects().length || b.closest(SEL.tweet)) continue;
      if (part.group === 'country') {
        if (!country) country = part.value;
      } else {
        groups[part.group].push({ value: part.value, fills: fillsOf(b) });
      }
    }
    for (var name in groups) {
      var group = groups[name];
      var fills = [];
      for (var j = 0; j < group.length; j++) fills.push(group[j].fills);
      var at = P.oddOneOut(fills);
      // No clear answer while a colour is still fading: keep the last clear one.
      if (at !== -1) ranking[name] = group[at].value;
      else if (!group.length) ranking[name] = null;
    }
    return P.rankingContext(ranking.window, ranking.metric, country);
  }

  function pageInfo() {
    var url = location.href;
    var surface = P.surfaceFromUrl(url);
    var context = P.contextFromUrl(url);
    if (surface === 'home' && !context) context = homeTab();
    if (surface === 'top_posts') context = rankingOf();
    return { url: url, surface: surface, context: context };
  }

  // ---- extraction ---------------------------------------------------------

  function textOf(node) {
    var out = '';
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
      } else if (n.nodeType === 1) {
        var tag = n.tagName;
        if (tag === 'IMG') out += n.getAttribute('alt') || '';
        else if (tag === 'BR') out += '\n';
        else out += textOf(n);
      }
    }
    return out;
  }

  function namePartsOf(el) {
    var out = { handle: null, name: null, verified: 0 };
    if (!el) return out;
    if (el.querySelector(SEL.verified)) out.verified = 1;
    var lines = (el.innerText || el.textContent || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line === '\u00b7') continue;
      if (!out.handle && line.charAt(0) === '@') {
        out.handle = line.slice(1).replace(/[^A-Za-z0-9_]/g, '') || null;
        continue;
      }
      if (!out.name) out.name = line;
    }
    return out;
  }

  function countsOf(article) {
    var groups = article.querySelectorAll(SEL.group);
    for (var i = 0; i < groups.length; i++) {
      var label = groups[i].getAttribute('aria-label') || '';
      if (/\b(repl|repost|like|bookmark|view)/i.test(label)) return P.parseCounts(label);
    }
    return P.parseCounts(null);
  }

  function linkHosts(root) {
    var hosts = [];
    var anchors = root.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var href = anchors[i].getAttribute('href') || '';
      if (href.charAt(0) === '/') continue;
      var hostName = '';
      try {
        hostName = new URL(href, location.href).hostname.toLowerCase().replace(/^www\./, '');
      } catch (e) {
        continue;
      }
      if (!hostName) continue;
      if (hostName === 'x.com' || hostName === 'twitter.com') continue;
      if (hostName === 't.co') {
        var shown = (anchors[i].textContent || '').trim();
        if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(shown)) hostName = shown.toLowerCase();
      }
      if (hosts.indexOf(hostName) === -1) hosts.push(hostName);
    }
    return hosts.length ? hosts.join(',') : null;
  }

  function mediaOf(article) {
    var flags = [];
    // A video sits inside a photo wrapper, so only count photos that hold no player.
    var photos = article.querySelectorAll(SEL.photo);
    for (var i = 0; i < photos.length; i++) {
      if (!photos[i].querySelector(SEL.video) && !photos[i].closest(SEL.video)) {
        flags.push('photo');
        break;
      }
    }
    if (article.querySelector(SEL.video)) flags.push('video');
    if (article.querySelector(SEL.gif)) flags.push('gif');
    return flags.length ? flags.join(',') : null;
  }

  function handlesIn(el) {
    var out = [];
    var anchors = el.querySelectorAll('a[href^="/"]');
    for (var i = 0; i < anchors.length; i++) {
      var href = anchors[i].getAttribute('href') || '';
      var h = href.slice(1).split(/[/?#]/)[0];
      if (!/^[A-Za-z0-9_]{1,15}$/.test(h)) continue;
      var shown = (anchors[i].textContent || '').trim();
      if (shown.charAt(0) !== '@') continue;
      if (out.indexOf(h) === -1) out.push(h);
    }
    return out.length ? out.join(',') : null;
  }

  function replyMeta(article) {
    var cached = replyCache.get(article);
    if (cached) return cached;
    var res = { isReply: false, replyTo: null };
    var all = (article.textContent || '').indexOf('Replying to') === -1 ? [] : article.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.children.length > 6) continue;
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.indexOf('Replying to') !== 0) continue;
      res.isReply = true;
      res.replyTo = handlesIn(el);
      break;
    }
    replyCache.set(article, res);
    return res;
  }

  // The quoted post's card is drawn after the post's own text, so its name block comes second.
  // Only that position is needed: no lock flag depends on finding the quote's block.
  function namesInOrder(article) {
    return article.querySelectorAll(SEL.userName);
  }

  // True when `a` is drawn before `b`.
  function drawnBefore(a, b) {
    var following = typeof Node !== 'undefined' && Node.DOCUMENT_POSITION_FOLLOWING ? Node.DOCUMENT_POSITION_FOLLOWING : 4;
    return (b.compareDocumentPosition(a) & following) !== 0;
  }

  function socialContextOf(article) {
    var el = article.querySelector(SEL.social);
    if (!el) return null;
    var t = (el.innerText || el.textContent || '').split('\n')[0].trim();
    if (!/\sreposted\b/i.test(t)) return null;
    t = t.replace(/\s+reposted\b.*$/i, '').trim();
    return t || null;
  }

  // Returns {post} on success, {skipped:true} for an ad, {} for a failure.
  function extract(article, info) {
    try {
      // The post's own timestamp is the one that links to it. A quoted post's timestamp has no link
      // and comes first when the post is the main one on its page.
      var times = article.querySelectorAll('time[datetime]');
      var timeEl = null;
      var link = null;
      for (var t = 0; t < times.length; t++) {
        var anchor = times[t].closest('a[href*="/status/"]');
        if (anchor) {
          timeEl = times[t];
          link = anchor;
          break;
        }
      }
      if (!link) return { skipped: true };
      var id = P.idFromHref(link.getAttribute('href') || '');
      if (!id) return {};

      var texts = article.querySelectorAll(SEL.text);
      // The post's own name block is drawn first; the quoted post's is second.
      var nameBlocks = namesInOrder(article);
      var ownName = nameBlocks[0] || null;
      var quoteName = nameBlocks[1] || null;
      // A text block after the quoted post's name block belongs to the quote, never to the post.
      // A post with no text of its own therefore has none, even when the quote supplies the only one.
      var split = quoteName
        ? P.pickPostText(Array.prototype.map.call(texts, function (el) { return drawnBefore(el, quoteName); }))
        : { own: texts.length ? 0 : -1, quote: texts.length > 1 ? 1 : -1 };
      var mainText = split.own >= 0 ? texts[split.own] : null;
      var quoteText = split.quote >= 0 ? texts[split.quote] : null;
      var hasQuoteText = quoteText !== null;
      // A lock in the post's own name block protects the post. A lock anywhere else protects the
      // quoted post, and its words must not upload either.
      var locks = P.lockFlags(ownName ? ownName.querySelectorAll(SEL.lock).length : 0,
        article.querySelectorAll(SEL.lock).length);
      var names = namePartsOf(ownName);
      var counts = countsOf(article);
      var reply = replyMeta(article);

      var created = null;
      var dt = timeEl.getAttribute('datetime');
      if (dt) {
        var ms = Date.parse(dt);
        if (!isNaN(ms)) created = Math.floor(ms / 1000);
      }

      return {
        post: {
          id: id,
          author: names.handle,
          author_name: names.name,
          verified: names.verified,
          protected: locks.protected,
          quote_protected: locks.quote_protected,
          text: mainText ? textOf(mainText).trim() || null : null,
          text_cut: article.querySelector(SEL.cut) ? 1 : 0,
          lang: mainText ? mainText.getAttribute('lang') : null,
          created_at: created,
          kind: null,
          thread_id: null,
          reply_to: reply.replyTo,
          quote_author: quoteName ? namePartsOf(quoteName).handle : null,
          quote_text: hasQuoteText ? textOf(quoteText).trim() || null : null,
          links: linkHosts(mainText || article),
          media: mediaOf(article),
          bookmarked: info.surface === 'bookmarks' ? 1 : 0,
          reposted_by: socialContextOf(article),
          replies: counts.replies,
          reposts: counts.reposts,
          likes: counts.likes,
          bookmarks: counts.bookmarks,
          views: counts.views,
          isReply: reply.isReply,
          hasQuote: hasQuoteText
        }
      };
    } catch (e) {
      return {};
    }
  }

  // ---- queueing -----------------------------------------------------------

  function signature(p) {
    return [
      p.replies,
      p.reposts,
      p.likes,
      p.bookmarks,
      p.views,
      p.text ? p.text.length : 0,
      p.text_cut,
      p.quote_text ? p.quote_text.length : 0
    ].join(',');
  }

  function keyOf(info, id) {
    return info.surface + '|' + (info.context || '') + '|' + id;
  }

  function payload(p, info, onScreen) {
    return {
      id: p.id,
      author: p.author,
      author_name: p.author_name,
      verified: p.verified,
      protected: p.protected,
      text: p.text,
      text_cut: p.text_cut,
      lang: p.lang,
      created_at: p.created_at,
      kind: p.kind,
      thread_id: p.thread_id,
      reply_to: p.reply_to,
      quote_author: p.quote_author,
      quote_text: p.quote_text,
      quote_protected: p.quote_protected,
      links: p.links,
      media: p.media,
      bookmarked: p.bookmarked,
      surface: info.surface,
      context: info.context,
      on_screen: onScreen,
      reposted_by: p.reposted_by,
      replies: p.replies,
      reposts: p.reposts,
      likes: p.likes,
      bookmarks: p.bookmarks,
      views: p.views,
      seen_at: now()
    };
  }

  function record(p, info, onScreen) {
    queue.posts.push(payload(p, info, onScreen));
  }

  function touchDrawn(info, id) {
    var key = keyOf(info, id);
    if (drawnIds.has(key)) return;
    if (drawnIds.size > 20000) drawnIds.clear();
    drawnIds.add(key);
    bump(info.surface, 'drawn');
  }

  function consider(p, info) {
    var key = keyOf(info, p.id);
    var prev = seen.get(key);
    var sig = signature(p);
    if (!prev) {
      seen.set(key, { onScreen: false, sig: sig, kind: p.kind, at: Date.now() });
      record(p, info, 0);
      bump(info.surface, 'saved');
      return;
    }
    prev.at = Date.now();
    if (prev.sig !== sig || prev.kind !== p.kind) {
      prev.sig = sig;
      prev.kind = p.kind;
      record(p, info, prev.onScreen ? 1 : 0);
    }
  }

  function pruneSeen() {
    if (seen.size <= SEEN_MAX) {
      var cutoff = Date.now() - SEEN_TTL_MS;
      if (seen.size < 500) return;
      seen.forEach(function (v, k) {
        if (v.at < cutoff) seen.delete(k);
      });
      return;
    }
    var drop = seen.size - SEEN_MAX;
    seen.forEach(function (v, k) {
      if (drop <= 0) return;
      seen.delete(k);
      drop -= 1;
    });
  }

  // ---- trends, authors, theme --------------------------------------------

  function scanTrends(info) {
    var cells = document.querySelectorAll(SEL.trend);
    if (!cells.length) return;
    var t = now();
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var lines = (cell.innerText || cell.textContent || '').split('\n');
      var parsed = P.parseTrendLines(lines);
      if (!parsed.name) continue;
      var surface = info.surface === 'explore' ? 'explore' : 'sidebar';
      var key = surface + '|' + parsed.name;
      var last = trendsSent.get(key);
      if (last && t - last < TREND_DEDUPE_S) continue;
      trendsSent.set(key, t);
      queue.trends.push({
        seen_at: t,
        surface: surface,
        rank: parsed.rank,
        name: parsed.name,
        category: parsed.category,
        detail: parsed.detail
      });
    }
  }

  function linkCount(parts) {
    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var href = anchors[i].getAttribute('href') || '';
      var hit = false;
      for (var j = 0; j < parts.length; j++) {
        if (href.slice(-parts[j].length) === parts[j]) hit = true;
      }
      if (!hit) continue;
      var line = (anchors[i].innerText || anchors[i].textContent || '').split('\n')[0];
      var m = line.match(/\d[\d.,]*\s*[KMBkmb]?/);
      if (!m) continue;
      var n = P.parseAbbrevNumber(m[0]);
      if (n !== null) return n;
    }
    return null;
  }

  function scanAuthor(info) {
    if (info.surface !== 'profile' || !info.context) return;
    if (authorSentFor === location.pathname) return;
    var header = document.querySelector(SEL.profileName);
    if (!header) return;
    var name = namePartsOf(header).name;
    var bioEl = document.querySelector(SEL.bio);
    var bio = bioEl ? (bioEl.innerText || bioEl.textContent || '').trim() : null;
    queue.authors.push({
      handle: info.context,
      name: name,
      verified: header.querySelector(SEL.verified) ? 1 : 0,
      protected: header.querySelector(SEL.lock) ? 1 : 0,
      followers: linkCount(['/followers', '/verified_followers']),
      following: linkCount(['/following']),
      bio: bio || null
    });
    authorSentFor = location.pathname;
  }

  function readTheme() {
    var cs = getComputedStyle(document.body);
    var accent = null;
    var btn = document.querySelector(SEL.newTweet);
    if (btn) accent = getComputedStyle(btn).backgroundColor || null;
    return { bg: cs.backgroundColor || null, fg: cs.color || null, accent: accent };
  }

  function scanTheme() {
    var theme = readTheme();
    var json = JSON.stringify(theme);
    if (json === themeJson) return;
    themeJson = json;
    send({ type: 'theme', bg: theme.bg, fg: theme.fg, accent: theme.accent });
  }

  // ---- scan ---------------------------------------------------------------

  function scan() {
    if (onDm()) return;
    if (!document.body) return;

    if (location.href !== lastHref) {
      lastHref = location.href;
      authorSentFor = null;
    }

    var info = pageInfo();
    var articles = document.querySelectorAll(SEL.tweet);
    var found = [];

    for (var i = 0; i < articles.length; i++) {
      var article = articles[i];
      if (!observed.has(article)) {
        observed.add(article);
        try {
          io.observe(article);
        } catch (e) {}
      }
      var res = extract(article, info);
      if (res.skipped) {
        if (!skippedSeen.has(article)) {
          skippedSeen.add(article);
          bump(info.surface, 'skipped');
        }
        continue;
      }
      if (!res.post) {
        if (!failedSeen.has(article)) {
          failedSeen.add(article);
          bump(info.surface, 'failed');
        }
        continue;
      }
      touchDrawn(info, res.post.id);
      found.push(res.post);
    }

    // Kind and thread link, assigned in document order.
    var mainIndex = -1;
    if (info.surface === 'post' && info.context) {
      for (var m = 0; m < found.length; m++) {
        if (found[m].id === info.context) {
          mainIndex = m;
          break;
        }
      }
    }
    if (mainIndex !== -1) mainSeenFor = info.context;
    for (var k = 0; k < found.length; k++) {
      var post = found[k];
      var own = post.isReply ? 'reply' : post.hasQuote ? 'quote' : 'post';
      if (info.surface === 'post' && info.context) {
        post.thread_id = info.context;
        if (mainIndex === -1) {
          // Main post not drawn: once it has been seen, what is drawn now sits below it.
          post.kind = mainSeenFor === info.context ? 'reply' : own;
        } else if (k > mainIndex) {
          post.kind = 'reply';
        } else {
          // The main post and the posts above it: anything with a post above it is a reply.
          post.kind = k > 0 ? 'reply' : own;
        }
      } else if (post.isReply) {
        post.kind = 'reply';
      } else if (post.hasQuote) {
        post.kind = 'quote';
      } else {
        post.kind = 'post';
      }
    }

    for (var n = 0; n < found.length; n++) consider(found[n], info);

    scanTrends(info);
    scanAuthor(info);
    scanTheme();
    pruneSeen();
  }

  function scheduleScan() {
    if (onDm()) return;
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = 0;
      scan();
    }, DEBOUNCE_MS);
  }

  // ---- flush --------------------------------------------------------------

  function flush() {
    var posts = queue.posts;
    var trends = queue.trends;
    var authors = queue.authors;
    var rows = [];
    for (var s in health) {
      if (Object.prototype.hasOwnProperty.call(health, s)) rows.push(health[s]);
    }
    queue.posts = [];
    queue.trends = [];
    queue.authors = [];
    health = {};

    if (!posts.length && !trends.length && !authors.length && !rows.length) return;
    send({ type: 'ingest', v: VERSION, posts: posts, trends: trends, authors: authors, health: rows });
  }

  // ---- entry --------------------------------------------------------------

  var io = new IntersectionObserver(
    function (entries) {
      if (onDm()) return;
      var info = pageInfo();
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry.isIntersecting) continue;
        var res = extract(entry.target, info);
        if (!res.post) continue;
        var p = res.post;
        var key = keyOf(info, p.id);
        var rec = seen.get(key);
        if (!rec) {
          rec = { onScreen: false, sig: signature(p), at: Date.now() };
          seen.set(key, rec);
          touchDrawn(info, p.id);
          record(p, info, 0);
          bump(info.surface, 'saved');
        }
        if (rec.onScreen) continue;
        rec.onScreen = true;
        rec.at = Date.now();
        record(p, info, 1);
      }
    },
    { threshold: 0 }
  );

  var mo = new MutationObserver(function () {
    if (onDm()) return;
    if (location.href !== lastHref) {
      lastHref = location.href;
      authorSentFor = null;
    }
    scheduleScan();
  });

  var started = false;

  function begin() {
    if (started || !document.body) return;
    started = true;
    mo.observe(document.body, { childList: true, subtree: true });
    scan();
    setInterval(flush, FLUSH_MS);
    setInterval(function () {
      if (onDm()) return;
      scanTheme();
    }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flush();
      else scheduleScan();
    });
  }

  function start() {
    if (!document.body) {
      setTimeout(start, 500);
      return;
    }
    if (onDm()) {
      // DMs are never read. Watch only the URL, and begin once the page leaves them.
      var wait = setInterval(function () {
        if (onDm()) return;
        clearInterval(wait);
        begin();
      }, 2000);
      return;
    }
    begin();
  }

  start();
})();
