// X-Port parsing helpers. Pure functions, no DOM access.
// Loaded as a content script before content.js, and imported by parse.test.js.

(function (root) {
  'use strict';

  var COUNT_WORDS = {
    reply: 'replies',
    replies: 'replies',
    repost: 'reposts',
    reposts: 'reposts',
    retweet: 'reposts',
    retweets: 'reposts',
    like: 'likes',
    likes: 'likes',
    bookmark: 'bookmarks',
    bookmarks: 'bookmarks',
    view: 'views',
    views: 'views'
  };

  var PROFILE_TABS = {
    with_replies: 1,
    media: 1,
    likes: 1,
    highlights: 1,
    articles: 1,
    followers: 1,
    following: 1,
    verified_followers: 1,
    subscriptions: 1,
    lists: 1,
    topics: 1,
    superfollows: 1,
    photo: 1
  };

  // Paths that are never a profile handle.
  var RESERVED = {
    i: 1,
    home: 1,
    explore: 1,
    search: 1,
    notifications: 1,
    messages: 1,
    compose: 1,
    settings: 1,
    jobs: 1,
    premium_sign_up: 1,
    account: 1,
    tos: 1,
    privacy: 1,
    logout: 1,
    login: 1,
    signup: 1,
    flow: 1,
    intent: 1,
    share: 1,
    hashtag: 1,
    about: 1,
    rules: 1,
    verified: 1,
    download: 1,
    connect_people: 1,
    releases: 1,
    grok: 1,
    x: 1,
    twitter: 1,
    en: 1,
    uk: 1
  };

  var ABBREV = { k: 1e3, m: 1e6, b: 1e9 };

  // "12.3K" -> 12300, "1,234" -> 1234, "2M" -> 2000000, junk -> null.
  function parseAbbrevNumber(value) {
    if (value === null || value === undefined) return null;
    var text = String(value).trim().replace(/,/g, '');
    if (!text) return null;
    var m = text.match(/^(-?\d+(?:\.\d+)?)\s*([kmb])?$/i);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    var mult = m[2] ? ABBREV[m[2].toLowerCase()] : 1;
    return Math.round(n * mult);
  }

  // "397 replies, 16085 reposts, 230598 likes, ..." -> numbers. All null when the label has no counts.
  function parseCounts(label) {
    var out = { replies: null, reposts: null, likes: null, bookmarks: null, views: null };
    if (typeof label !== 'string' || !label) return out;
    var re = /(\d[\d.,]*\s*[kmb]?)\s+([a-z]+)/gi;
    var m;
    var found = false;
    while ((m = re.exec(label)) !== null) {
      var key = COUNT_WORDS[m[2].toLowerCase()];
      if (!key || out[key] !== null) continue;
      var n = parseAbbrevNumber(m[1]);
      if (n !== null) { out[key] = n; found = true; }
    }
    // X leaves a count out of the label when it is zero. Views are the exception: every reply, repost,
    // like or bookmark takes a view, so a label with counts and no views means X did not show them.
    if (found) for (var k in out) if (out[k] === null && k !== 'views') out[k] = 0;
    return out;
  }

  // "/handle/status/123?s=20" or a full URL -> "123".
  function idFromHref(href) {
    if (typeof href !== 'string' || !href) return null;
    var m = href.match(/\/status(?:es)?\/(\d+)/);
    return m ? m[1] : null;
  }

  function pathOf(url) {
    try {
      return new URL(url, 'https://x.com').pathname || '/';
    } catch (e) {
      return '/';
    }
  }

  function segments(url) {
    return pathOf(url).split('/').filter(Boolean);
  }

  function surfaceFromUrl(url) {
    if (typeof url !== 'string' || !url) return 'other';
    var seg;
    try {
      seg = segments(url);
    } catch (e) {
      return 'other';
    }
    if (!seg.length) return 'home';

    var s0 = seg[0];
    var s1 = (seg[1] || '').toLowerCase();
    var l0 = s0.toLowerCase();

    if (l0 === 'home' && seg.length === 1) return 'home';
    if (l0 === 'search') return 'search';
    if (l0 === 'explore') return 'explore';

    if (l0 === 'i') {
      if (s1 === 'bookmarks') return 'bookmarks';
      // X moved bookmarks to /i/history, with likes on a second tab.
      if (s1 === 'history') {
        var tab = (seg[2] || '').toLowerCase();
        return !tab || tab === 'bookmarks' ? 'bookmarks' : tab === 'likes' ? 'likes' : 'other';
      }
      if (s1 === 'lists' && seg[2]) return 'list';
      if (s1 === 'communities') return 'community';
      if (s1 === 'jf') {
        var rest = seg.slice(2).join('/').toLowerCase();
        if (rest.indexOf('creators/inspiration/top_posts') === 0) return 'top_posts';
        return 'other';
      }
      return 'other';
    }

    if (seg.length >= 3 && s1 === 'status') {
      return RESERVED[l0] ? 'other' : 'post';
    }

    if (!RESERVED[l0] && /^[A-Za-z0-9_]{1,15}$/.test(s0)) {
      if (seg.length === 1) return 'profile';
      // /i/communities redirects here: the feed of the communities this account joined.
      if (s1 === 'communities') return 'community';
      if (PROFILE_TABS[s1]) return 'profile';
    }

    return 'other';
  }

  // Search words, profile handle, post id, list id. The Home tab and the top posts ranking
  // are not in the URL; the content script reads them from the drawn page.
  function contextFromUrl(url) {
    var seg;
    var u;
    try {
      u = new URL(url, 'https://x.com');
      seg = u.pathname.split('/').filter(Boolean);
    } catch (e) {
      return null;
    }
    var surface = surfaceFromUrl(u.href);
    var s1 = (seg[1] || '').toLowerCase();

    if (surface === 'search') {
      var q = u.searchParams.get('q');
      if (!q) return null;
      var tab = (u.searchParams.get('f') || '').toLowerCase();
      return tab === 'live' ? q + ' [latest]' : q;
    }
    if (surface === 'post') return seg[2] || null;
    if (surface === 'profile') return seg[0] || null;
    if (surface === 'list') return seg[2] || null;
    if (surface === 'community') return seg[2] || null;
    return null;
  }

  var RANK_RE = /^\d{1,4}$/;
  var TRENDING_RE = /^trending\b/i;
  var WITH_RE = /^trending with\s+(.+)$/i;

  // innerText lines of a trend cell -> {rank, name, category, detail}.
  function parseTrendLines(lines) {
    var out = { rank: null, name: null, category: null, detail: null };
    var clean = [];
    if (Array.isArray(lines)) {
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line === null || line === undefined) continue;
        var t = String(line).replace(/\s+/g, ' ').trim();
        if (!t || t === '\u00b7' || t === '\u2022') continue;
        clean.push(t);
      }
    }
    if (!clean.length) return out;

    var at = 0;
    if (RANK_RE.test(clean[0])) {
      out.rank = parseInt(clean[0], 10);
      at = 1;
    }

    var head = clean[at];
    if (head && head.indexOf('\u00b7') !== -1) {
      var parts = head.split('\u00b7');
      var cat = parts[0].trim();
      if (cat) out.category = cat;
      at += 1;
    } else if (head && TRENDING_RE.test(head) && clean[at + 1]) {
      out.category = head;
      at += 1;
    }

    for (var j = at; j < clean.length; j++) {
      var m = clean[j].match(WITH_RE);
      if (m) {
        out.detail = m[1].trim() || null;
        continue;
      }
      if (out.name === null) out.name = clean[j];
      else if (out.detail === null) out.detail = clean[j];
    }

    return out;
  }

  // ---- top posts ranking --------------------------------------------------

  // Two regional-indicator letters make a flag.
  var FLAG_RE = /^(?:\uD83C[\uDDE6-\uDDFF]){2}\s*(\S.*)$/;

  // A filter button on the top posts page: "Last 24h", "Most Likes", or a flag and a country.
  function rankingPart(label) {
    var t = String(label == null ? '' : label).replace(/\s+/g, ' ').trim();
    if (!t || t.length > 40) return null;
    var m = t.match(/^Last (\S.*)$/i);
    if (m) return { group: 'window', value: m[1].toLowerCase() };
    m = t.match(/^Most (\S.*)$/i);
    if (m) return { group: 'metric', value: m[1].toLowerCase() };
    m = t.match(FLAG_RE);
    if (m) return { group: 'country', value: m[1] };
    return null;
  }

  // Index of the one entry that differs while all the others match, or -1.
  function oddOneOut(list) {
    if (!list || list.length < 3) return -1;
    var odd = -1;
    var rest = list[0] === list[1] ? list[0] : list[2];
    for (var i = 0; i < list.length; i++) {
      if (list[i] === rest) continue;
      if (odd !== -1) return -1;
      odd = i;
    }
    return odd;
  }

  // "24h · likes · USA". Null unless both the window and the metric are known.
  function rankingContext(win, metric, country) {
    if (!win || !metric) return null;
    return country ? win + ' · ' + metric + ' · ' + country : win + ' · ' + metric;
  }

  // ---- pool sync ----------------------------------------------------------

  // Where the lock badges sit decides what is private. `own` counts the badges in the post's own
  // name block; `all` counts every badge drawn in the article. A lock in the author's block makes
  // the post itself protected. Any other lock belongs to a quoted post, and that post's words
  // must not upload either, so the whole row is treated as protected.
  function lockFlags(own, all) {
    var mine = own > 0 ? 1 : 0;
    var total = all > 0 ? all : 0;
    return { protected: mine, quote_protected: total - (mine ? Math.min(own, total) : 0) > 0 ? 1 : 0 };
  }

  // The text blocks of a post in document order. `beforeQuote` says whether each one is drawn
  // before the quoted post's name block. The post's own text is the first block before the quote;
  // a post with no text of its own has none, even when the quote supplies the only block.
  function pickPostText(beforeQuote) {
    var out = { own: -1, quote: -1 };
    if (!beforeQuote || typeof beforeQuote.length !== 'number') return out;
    for (var i = 0; i < beforeQuote.length; i++) {
      if (beforeQuote[i]) { if (out.own === -1) out.own = i; }
      else if (out.quote === -1) out.quote = i;
    }
    return out;
  }

  // The sync part of the status bar, from a host reply's sync object.
  // {text, at} where at is the last pull time to show after the text, or null for no sync state.
  function syncStatus(sync) {
    if (!sync || typeof sync !== 'object' || sync.configured !== true) return null;
    if (sync.update_needed) return { text: 'Update needed', at: null };
    var pending = typeof sync.pending === 'number' ? sync.pending : parseAbbrevNumber(sync.pending);
    if (pending !== null && pending > 0) return { text: pending + ' to upload', at: null };
    var last = typeof sync.last_pull === 'number' ? sync.last_pull : null;
    if (last !== null && !isFinite(last)) last = null;
    return { text: 'Synced', at: last };
  }

  // What the side panel shows for the X tab in its window, from the tab's own state and the reply
  // to its ping. 'none' when there is nothing to judge, 'ok' when the tab answers, 'stale' when an
  // x.com tab is loaded but its content script is gone (the extension was reloaded or updated).
  function captureState(tab, pong) {
    if (!tab) return 'none';
    var url = tab.url;
    if (typeof url !== 'string' || url.indexOf('https://x.com/') !== 0) return 'none';
    if (tab.status !== 'complete') return 'none';
    if (pong && pong.ok) return 'ok';
    return 'stale';
  }

  var api = {
    parseAbbrevNumber: parseAbbrevNumber,
    parseCounts: parseCounts,
    idFromHref: idFromHref,
    surfaceFromUrl: surfaceFromUrl,
    contextFromUrl: contextFromUrl,
    parseTrendLines: parseTrendLines,
    rankingPart: rankingPart,
    oddOneOut: oddOneOut,
    rankingContext: rankingContext,
    lockFlags: lockFlags,
    pickPostText: pickPostText,
    syncStatus: syncStatus,
    captureState: captureState
  };

  root.XPortParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
