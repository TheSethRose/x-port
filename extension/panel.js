// X-Port side panel. A read-only view of the local database, one host query per tab.

import './parse.js';

const P = globalThis.XPortParse;

const $ = (id) => document.getElementById(id);

const PAGE = 25;
const MAX_ROWS = 200;

const state = {
  tab: 'today',
  by: 'speed',
  // The number each post row leads with. 'auto' follows the sort.
  lead: 'auto',
  // The id of the post open in the post view, or null when a tab is showing.
  post: null,
  dir: 'desc',
  since: '24h',
  kind: 'all',
  format: 'all',
  surface: 'all',
  ranking: 'all',
  limit: PAGE,
  trendSince: '24h',
  trendSort: 'seen',
  trendsOpen: false,
  risingSort: 'score',
  risingKind: 'all',
  risingContext: 'all',
  tq: '',
  q: '',
  last: {},
  lastCapture: null,
  sync: null,
  // 'none' when the panel's X tab cannot be judged, 'ok' when its script answers, 'stale' when not.
  capture: 'none',
  captureTab: null,
  error: null
};

const SURFACES = {
  home: 'Home',
  search: 'Search',
  explore: 'Explore',
  post: 'Post page',
  profile: 'Profiles',
  bookmarks: 'Bookmarks',
  likes: 'Likes',
  list: 'Lists',
  community: 'Communities',
  top_posts: 'Top posts',
  sidebar: 'Sidebar',
  other: 'Other'
};

// ---- icons ---------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  chart: ['M3 3v16a2 2 0 0 0 2 2h16', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  list: ['M3 12h.01', 'M3 18h.01', 'M3 6h.01', 'M8 12h13', 'M8 18h13', 'M8 6h13'],
  trending: ['M22 7l-8.5 8.5-5-5L2 17', 'M16 7h6v6'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  heart: ['M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'],
  repeat: ['M17 2l4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'M7 22l-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
  message: ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'],
  bookmark: ['M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16Z'],
  external: ['M15 3h6v6', 'M10 14L21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z', 'M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2'],
  check: ['M20 6L9 17l-5-5'],
  refresh: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
  search: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z', 'M21 21l-4.3-4.3'],
  x: ['M18 6L6 18', 'M6 6l12 12'],
  down: ['M12 5v14', 'M19 12l-7 7-7-7'],
  up: ['M12 19V5', 'M5 12l7-7 7 7'],
  hash: ['M4 9h16', 'M4 15h16', 'M10 3L8 21', 'M16 3l-2 18'],
  reset: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  chevron: ['M9 18l6-6-6-6'],
  back: ['M19 12H5', 'M12 19l-7-7 7-7']
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  for (const d of ICONS[name] || []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

for (const node of document.querySelectorAll('[data-icon]')) node.appendChild(icon(node.dataset.icon));

// ---- helpers -------------------------------------------------------------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function trim1(n) {
  return n.toFixed(1).replace(/\.0$/, '');
}

function fmtNum(v) {
  const n = num(v);
  if (n === null) return '—';
  if (n >= 1e9) return trim1(n / 1e9) + 'B';
  if (n >= 1e6) return trim1(n / 1e6) + 'M';
  if (n >= 1e3) return trim1(n / 1e3) + 'K';
  return String(Math.round(n));
}

function fmtPct(v) {
  const r = num(v);
  return r === null ? '—' : (r * 100).toFixed(r < 0.1 ? 1 : 0) + '%';
}

function fmtBytes(v) {
  const n = num(v);
  if (n === null) return '—';
  if (n >= 1e9) return trim1(n / 1e9) + ' GB';
  if (n >= 1e6) return trim1(n / 1e6) + ' MB';
  return Math.max(1, Math.round(n / 1e3)) + ' KB';
}

function fmtClock(ts) {
  const n = num(ts);
  if (n === null) return '—';
  return new Date(n * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function fmtAgo(ts) {
  const n = num(ts);
  if (n === null) return '';
  const s = Math.max(0, Math.floor(Date.now() / 1000 - n));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

// A post's age at a reading, from seconds.
function fmtAge(seconds) {
  const s = Math.max(0, num(seconds) || 0);
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s <= 172800) return trim1(s / 3600) + 'h';
  return Math.round(s / 86400) + 'd';
}

// Projected views. A reading under 2 hours old gives a rough estimate, marked with ~.
function fmtEst(row) {
  return (row.rough ? '~' : '') + fmtNum(row.projected);
}

function postUrl(row) {
  return 'https://x.com/' + (handle(row) || 'i') + '/status/' + encodeURIComponent(row.id);
}

function hourLabel(h) {
  return (h % 12 || 12) + (h < 12 ? ' AM' : ' PM');
}

function clean(text) {
  return typeof text === 'string' ? text.trim() : '';
}

function handle(row) {
  return typeof row.author === 'string' ? row.author.replace(/^@/, '') : '';
}

// The host tags each term with its kind ("word:agent", "domain:github.com"); show only the term.
function termLabel(term) {
  return String(term || '').replace(/^[a-z]+:/, '');
}

function fill(node, children, emptyText) {
  node.textContent = '';
  if (!children.length) {
    // A plain message, or a ready-made empty state with its own actions.
    node.appendChild(typeof emptyText === 'string' ? el('div', 'empty', emptyText) : emptyText);
    return;
  }
  for (const child of children) node.appendChild(child);
}

// ---- theme ---------------------------------------------------------------

function luma(color) {
  const parts = String(color).match(/[\d.]+/g);
  if (!parts || parts.length < 3) return null;
  const [r, g, b] = parts.map(Number);
  if (![r, g, b].every(Number.isFinite)) return null;
  if (parts.length > 3 && Number(parts[3]) === 0) return null;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function isDark(color) {
  const l = luma(color);
  return l === null ? null : l < 128;
}

function applyTheme(theme) {
  if (!theme || typeof theme !== 'object') return;
  const root = document.documentElement;
  if (typeof theme.bg === 'string' && theme.bg) root.style.setProperty('--xp-bg', theme.bg);
  if (typeof theme.fg === 'string' && theme.fg) root.style.setProperty('--xp-fg', theme.fg);
  if (typeof theme.accent === 'string' && theme.accent) {
    root.style.setProperty('--xp-accent', theme.accent);
    const l = luma(theme.accent);
    if (l !== null) root.style.setProperty('--xp-on-accent', l > 170 ? '#0f1419' : '#fff');
  }
  const dark = typeof theme.bg === 'string' ? isDark(theme.bg) : null;
  if (dark !== null) root.style.colorScheme = dark ? 'dark' : 'light';
}

// ---- status bar ----------------------------------------------------------

function showError(message) {
  state.error = message ? String(message) : null;
  $('err').hidden = !state.error;
  $('err').textContent = state.error || '';
  renderStatus();
}

function renderStatus() {
  const dot = $('dot');
  const stale = !state.error && state.capture === 'stale';
  $('refresh-tab').hidden = !stale;
  $('status-meta').hidden = stale;
  if (state.error) {
    dot.dataset.tone = 'error';
    $('status').textContent = 'Not connected';
    $('status-meta').textContent = '';
    renderSync(null);
    return;
  }
  if (stale) {
    dot.dataset.tone = 'warn';
    $('status').textContent = 'Not saving';
    $('status-meta').textContent = '';
    renderSync(state.sync);
    return;
  }
  const last = num(state.lastCapture);
  const fresh = last !== null && Date.now() / 1000 - last < 120;
  dot.dataset.tone = fresh ? 'ok' : 'idle';
  $('status').textContent = fresh ? 'Saving' : 'Idle';
  $('status-meta').textContent = last === null ? 'Nothing saved yet' : 'Last saved ' + fmtAgo(last) + ' ago';
  renderSync(state.sync);
}

function newer(a, b) {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// A newer release: a button that installs it, or plain text on a repo checkout, which uses git pull.
function renderUpdate() {
  const u = state.update, node = $('update');
  const show = !!u && typeof u.latest === 'string' && newer(u.latest, u.current);
  node.hidden = !show;
  if (!show) return;
  node.disabled = !u.can_apply || !!state.updating;
  node.textContent = state.updating ? 'Updating' : u.can_apply ? 'Update to v' + u.latest : 'Update available';
}

// The pool sync state, in a few words, or nothing when sync is off or unset.
function renderSync(sync) {
  const node = $('sync');
  const s = P ? P.syncStatus(sync) : null;
  node.hidden = !s;
  node.textContent = s ? (s.at === null ? s.text : s.text + ' ' + fmtAgo(s.at) + ' ago') : '';
}

// ---- capture check -------------------------------------------------------

// Pings the content script of an X tab. A rejected promise, or no answer, means the tab's script is
// gone: it died when the extension was reloaded, so the tab saves nothing until it is refreshed.
function pingTab(tab) {
  try {
    return chrome.tabs.sendMessage(tab.id, { type: 'xport-ping' }).catch(() => null);
  } catch (e) {
    return Promise.resolve(null);
  }
}

let checkSeq = 0;

// Judges the active X tab of the panel's own window. Only the newest check applies.
async function checkCapture() {
  const mine = ++checkSeq;
  let tab = null;
  let capture = 'none';
  try {
    const win = await chrome.windows.getCurrent();
    [tab] = await chrome.tabs.query({ active: true, windowId: win && win.id });
    capture = P.captureState(tab, tab ? await pingTab(tab) : null);
    // The script loads at document_idle, so a tab still starting its script gets one more try.
    if (capture === 'stale') {
      await new Promise((done) => setTimeout(done, 1500));
      if (mine !== checkSeq) return;
      capture = P.captureState(tab, await pingTab(tab));
    }
  } catch (e) {
    capture = 'none';
  }
  if (mine !== checkSeq) return;
  state.capture = capture;
  state.captureTab = capture === 'stale' ? tab.id : null;
  renderStatus();
}

function renderFailBadge(count) {
  const n = num(count) || 0;
  $('fail-badge').hidden = n <= 0;
  $('fail-badge').textContent = n > 99 ? '99+' : String(n);
}

// ---- posts ---------------------------------------------------------------

const COUNTS = [
  ['likes', 'heart', 'Likes'],
  ['reposts', 'repeat', 'Reposts'],
  ['replies', 'message', 'Replies'],
  ['views', 'eye', 'Views'],
  ['bookmarks', 'bookmark', 'Bookmarks']
];

// The number a row leads with follows the sort. Returns [value, unit, the count it stands for],
// plus an icon and its tooltip when the lead uses an icon in place of a unit.
function leadOf(row, by) {
  if (by === 'rate') return [fmtPct(row.rate), 'like rate', null];
  if (by === 'lift') {
    const l = num(row.lift);
    return [l === null ? '—' : (l >= 10 ? Math.round(l) : trim1(l)) + '×', 'vs usual', null];
  }
  if (by === 'speed') return [fmtNum(row.speed), 'likes/hr', null];
  if (by === 'projected') {
    // An icon instead of words: the views eye for a real count, a trend line for an estimate.
    if (num(row.projected) !== null && !row.estimated) return [fmtNum(row.projected), '', 'views', 'eye', 'Views'];
    return [fmtEst(row), '', null, 'trending', num(row.projected) === null ? 'No estimate yet'
      : (row.rough ? 'Rough estimate' : 'Estimate') + ' of views at 48 hours old'];
  }
  const count = COUNTS.some((c) => c[0] === by) ? by : 'likes';
  return [fmtNum(row[count]), count, count];
}

function stat(name, value, label) {
  const span = el('span');
  span.title = label;
  span.appendChild(icon(name));
  span.appendChild(document.createTextNode(fmtNum(value)));
  return span;
}

// Copies what text() returns, then shows for a moment whether it worked.
function copyButton(text) {
  const copy = el('button', 'icon-btn');
  copy.type = 'button';
  const set = (name, label) => {
    copy.textContent = '';
    copy.appendChild(icon(name));
    copy.title = label;
    copy.setAttribute('aria-label', label);
  };
  set('copy', 'Copy text');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text());
      set('check', 'Copied');
    } catch (e) {
      set('x', 'Copy failed');
    }
    setTimeout(() => set('copy', 'Copy text'), 1400);
  });
  return copy;
}

// Opens the post on X in a new tab.
function openLink(url) {
  const link = el('a', 'icon-btn');
  if (url) link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = 'Open on X';
  link.setAttribute('aria-label', 'Open on X');
  link.appendChild(icon('external'));
  return link;
}

function postRow(row, index, by, listId) {
  const item = el('div', 'post');
  const top = el('div', 'post-row');
  top.appendChild(el('span', 'rank', index + 1));

  const main = el('div', 'post-main');
  const head = el('div', 'post-head');
  const name = handle(row);
  if (name) {
    const who = el('button', 'who', '@' + name);
    who.type = 'button';
    who.title = 'Show only @' + name;
    who.addEventListener('click', () => {
      // Inside the Posts tab this narrows the current view; from elsewhere it starts clean.
      const keep = listId === 'posts-list'
        ? { kind: state.kind, format: state.format, surface: state.surface, ranking: state.ranking } : {};
      showPosts({ ...keep, q: '@' + name });
    });
    head.appendChild(who);
  } else {
    head.appendChild(el('span', 'who', '@unknown'));
  }
  const age = fmtAgo(row.created_at);
  if (age) head.appendChild(el('span', 'sub', age));
  const acts = el('span', 'acts');
  acts.appendChild(openLink(postUrl(row)));
  acts.appendChild(copyButton(() => clean(row.text)));
  head.appendChild(acts);

  const [value, unit, shown, glyph, hint] = leadOf(row, by);
  const lead = el('span', 'lead');
  if (glyph) {
    lead.title = hint;
    lead.appendChild(icon(glyph));
    lead.appendChild(el('span', 'sr-only', hint));
  }
  lead.appendChild(el('strong', null, value));
  if (unit) lead.appendChild(el('span', null, unit));
  head.appendChild(lead);
  main.appendChild(head);

  // The text opens the post view. The handle and the two icons keep their own jobs.
  const body = el('button', 'post-body');
  body.type = 'button';
  body.appendChild(el('span', 'post-text', clean(row.text) || '(no text)'));
  const stats = el('span', 'stats');
  for (const [key, glyph, label] of COUNTS) {
    if (key === shown || num(row[key]) === null) continue;
    const count = stat(glyph, row[key], label);
    // A post under 48 hours old also shows where its views are heading, unless the row already leads with that.
    if (key === 'views' && row.estimated && by !== 'projected' && num(row.projected) > num(row.views)) {
      count.title = 'Views now, then ' + (row.rough ? 'a rough estimate of' : 'estimated') + ' views at 48 hours';
      count.appendChild(document.createTextNode(' \u2192 ' + fmtEst(row)));
    }
    stats.appendChild(count);
  }
  if (stats.childNodes.length) body.appendChild(stats);
  main.appendChild(body);
  top.appendChild(main);
  item.appendChild(top);

  // A click anywhere on the row opens the post view, not only on the text.
  top.addEventListener('click', (event) => {
    if (!event.target.closest('button.who, .icon-btn')) openPost(row, body);
  });
  return item;
}

function renderPostList(id, rows, by, emptyText) {
  const list = Array.isArray(rows) ? rows : [];
  fill($(id), list.map((row, i) => postRow(row, i, by, id)), emptyText);
}

// ---- post view -----------------------------------------------------------

function svgPath(cls, d, tip) {
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('class', cls);
  path.setAttribute('d', d);
  if (tip) {
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = tip;
    path.appendChild(title);
  }
  return path;
}

// Views by post age: a line through the readings, then a dashed line to the estimate at 48 hours.
// Returns null when there are fewer than two points to join.
function viewsChart(row, readings) {
  const born = num(row.created_at);
  if (born === null) return null;
  const points = readings.filter((r) => num(r.views) !== null && num(r.seen_at) !== null)
    .map((r) => ({ age: Math.max(0, r.seen_at - born), views: num(r.views) }));
  const goal = row.estimated && num(row.projected) !== null ? { age: 48 * 3600, views: num(row.projected) } : null;
  const all = goal ? [...points, goal] : points;
  if (!points.length || all.length < 2) return null;
  const maxAge = Math.max(...all.map((p) => p.age)), maxViews = Math.max(1, ...all.map((p) => p.views));
  const at = (p) => trim1((p.age / (maxAge || 1)) * 100) + ' ' + trim1(100 - (p.views / maxViews) * 100);

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Views by post age, ' + points.length + (points.length === 1 ? ' reading' : ' readings')
    + (goal ? ', then the estimate at 48 hours' : ''));
  svg.appendChild(svgPath('base', 'M0 100H100'));
  if (points.length > 1) svg.appendChild(svgPath('line', 'M' + points.map(at).join('L')));
  if (goal) svg.appendChild(svgPath('line est', 'M' + at(points[points.length - 1]) + 'L' + at(goal)));
  // A dot is a zero-length line with round ends, so it stays round while the chart stretches.
  const dot = (p, tip, hollow) => {
    const d = 'M' + at(p) + 'h0';
    svg.appendChild(svgPath('ring', d));
    svg.appendChild(svgPath('dot', d));
    if (hollow) svg.appendChild(svgPath('hole', d));
    svg.appendChild(svgPath('hit', d, tip));
  };
  for (const p of points) dot(p, fmtAge(p.age) + ' old \u00b7 ' + fmtNum(p.views) + ' views');
  if (goal) dot(goal, '48h old \u00b7 ' + fmtEst(row) + ' views, ' + (row.rough ? 'a rough estimate' : 'an estimate'), true);

  const chart = el('div', 'chart');
  chart.appendChild(el('span', 'chart-top', fmtNum(maxViews)));
  chart.appendChild(svg);
  const axis = el('div', 'spark-axis');
  axis.appendChild(el('span', null, '0h'));
  axis.appendChild(el('span', null, fmtAge(maxAge)));
  chart.appendChild(axis);
  return chart;
}

function metric(value, label, tip) {
  const box = el('div', 'metric');
  if (tip) box.title = tip;
  box.appendChild(el('span', 'metric-value', value));
  box.appendChild(el('span', 'metric-label', label));
  return box;
}

function section(title, meta, child) {
  const box = el('section', 'section');
  const head = el('div', 'section-head');
  head.appendChild(el('h2', 'section-title', title));
  if (meta) head.appendChild(el('span', 'section-meta', meta));
  box.appendChild(head);
  box.appendChild(child);
  return box;
}

// The reply carries the post's row and its readings. Opening the view draws the row it was opened
// from first, with readings: null, so the text is there before the host answers.
function renderPost(reply) {
  const row = reply.row;
  $('pv-open').hidden = !row;
  $('pv-copy').hidden = !row;
  if (!row) {
    $('pv-who').textContent = '';
    $('pv-age').textContent = '';
    fill($('pv-body'), [], 'This post is not saved');
    return;
  }
  state.postText = clean(row.text);
  $('pv-who').textContent = '@' + (handle(row) || 'unknown');
  $('pv-age').textContent = fmtAgo(row.created_at);
  $('pv-open').href = postUrl(row);
  const parts = [el('p', 'pv-text', state.postText || '(no text)')];
  const readings = Array.isArray(reply.readings) ? reply.readings : null;
  if (readings) {
    const stats = el('div', 'stats');
    for (const [key, glyph, label] of COUNTS) if (num(row[key]) !== null) stats.appendChild(stat(glyph, row[key], label));
    if (stats.childNodes.length) parts.push(stats);

    const lift = num(row.lift);
    const metrics = el('div', 'card metrics');
    metrics.appendChild(row.estimated
      ? metric(fmtEst(row), 'Est. 48h', (row.rough ? 'Rough estimate' : 'Estimate') + ' of views at 48 hours old')
      : metric(fmtNum(row.projected), 'At 48h', num(row.projected) === null ? 'No estimate yet' : 'Views, read at 48 hours old or later'));
    metrics.appendChild(metric(fmtNum(row.speed), 'Likes/hr', 'Likes per hour at the first reading'));
    metrics.appendChild(metric(lift === null ? '\u2014' : (lift >= 10 ? Math.round(lift) : trim1(lift)) + '\u00d7', 'Vs usual',
      'Likes against this author\u2019s usual'));
    metrics.appendChild(metric(fmtPct(row.rate), 'Like rate', 'Likes per view'));
    parts.push(metrics);

    const chart = viewsChart(row, readings);
    if (chart) {
      const card = el('div', 'card');
      card.appendChild(chart);
      parts.push(section('Views', null, card));
    }

    if (readings.length) {
      const list = el('div', 'list');
      for (const r of [...readings].reverse()) {
        const line = el('div', 'reading');
        const age = num(row.created_at) === null ? fmtClock(r.seen_at) : fmtAge(r.seen_at - row.created_at) + ' old';
        line.appendChild(el('span', 'reading-age', age));
        line.appendChild(el('span', 'reading-where', SURFACES[r.surface] || r.surface || 'Other'));
        const counts = el('span', 'stats');
        for (const [key, glyph, label] of [['views', 'eye', 'Views'], ['likes', 'heart', 'Likes']]) {
          if (num(r[key]) !== null) counts.appendChild(stat(glyph, r[key], label));
        }
        line.appendChild(counts);
        list.appendChild(line);
      }
      parts.push(section('Readings', String(readings.length), list));
    }
  }
  fill($('pv-body'), parts, '');
}

// Opens the post view over the tabs. The tab underneath keeps its place for the way back.
function openPost(row, opener) {
  const panel = document.querySelector('ui-tabs-panel[data-selected]');
  state.back = { panel, top: panel ? panel.scrollTop : 0, opener };
  state.post = String(row.id);
  state.last.post = null;
  renderPost({ row, readings: null });
  $('tabs').hidden = true;
  $('post-view').hidden = false;
  $('pv-body').scrollTop = 0;
  $('pv-back').focus();
  load(true);
}

function closePost() {
  if (!state.post) return;
  state.post = null;
  $('post-view').hidden = true;
  $('tabs').hidden = false;
  const { panel, top, opener } = state.back || {};
  if (panel) panel.scrollTop = top;
  if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  load(false);
}

// ---- tab renderers -------------------------------------------------------

function renderToday(reply) {
  const today = reply.today || {};
  $('m-posts').textContent = fmtNum(today.posts);
  $('m-authors').textContent = fmtNum(today.authors);
  $('m-trends').textContent = fmtNum(today.trends);
  $('m-total').textContent = fmtNum((reply.totals || {}).posts);

  const hourly = Array.isArray(reply.hourly) ? reply.hourly : [];
  const max = Math.max(1, ...hourly.map((n) => num(n) || 0));
  const nowHour = new Date().getHours();
  const chart = $('hourly');
  chart.textContent = '';
  let peak = -1;
  hourly.forEach((value, h) => {
    const n = num(value) || 0;
    const bar = el('span');
    bar.style.height = Math.round((n / max) * 100) + '%';
    bar.title = hourLabel(h) + ' · ' + n;
    if (!n) bar.dataset.empty = '';
    if (h === nowHour) bar.dataset.now = '';
    if (n && (peak < 0 || n > hourly[peak])) peak = h;
    chart.appendChild(bar);
  });
  $('hourly-meta').textContent = peak < 0 ? '' : 'Peak ' + hourLabel(peak) + ' · ' + hourly[peak];

  const rising = Array.isArray(reply.rising) ? reply.rising : [];
  fill(
    $('rising-chips'),
    rising.map((term) => {
      const chip = el('button', 'chip');
      chip.type = 'button';
      const label = termLabel(term.term);
      chip.title = 'Search saved posts for ' + label;
      chip.appendChild(el('span', null, label));
      chip.appendChild(el('span', 'chip-n', fmtNum(term.posts)));
      chip.addEventListener('click', () => goSearch(label));
      return chip;
    }),
    'No rising topics yet'
  );

  renderPostList('today-top', reply.top, 'speed', 'No posts saved in the last 24 hours');

  const surfaces = Array.isArray(reply.surfaces) ? reply.surfaces : [];
  const top = Math.max(1, ...surfaces.map((s) => num(s.n) || 0));
  fill(
    $('surfaces'),
    surfaces.map((s) => {
      const label = SURFACES[s.surface] || s.surface || 'Other';
      const row = el('button', 'bar');
      row.type = 'button';
      row.title = 'Show posts seen on ' + label;
      row.addEventListener('click', () => showPosts({ surface: s.surface }));
      row.appendChild(el('span', 'bar-label', label));
      const track = el('span', 'bar-track');
      const bar = el('span', 'bar-fill');
      bar.style.width = Math.round(((num(s.n) || 0) / top) * 100) + '%';
      track.appendChild(bar);
      row.appendChild(track);
      row.appendChild(el('span', 'bar-n', fmtNum(s.n)));
      return row;
    }),
    'Nothing saved today'
  );
}

function filtersOn() {
  return Object.values(FILTERS).some((key) => state[key] !== 'all');
}

function resetFilters() {
  Object.assign(state, { kind: 'all', format: 'all', surface: 'all', ranking: 'all' });
  reloadPosts();
}

// An empty Posts list offers whatever would widen it: a longer window, fewer filters.
function emptyPosts() {
  const narrowed = state.q !== '' || filtersOn() || state.since !== 'all';
  const box = el('div', 'empty', narrowed ? 'No saved posts match' : 'Nothing saved yet');
  const actions = el('div', 'empty-actions');
  const add = (label, run) => {
    const button = el('button', 'pill', label);
    button.type = 'button';
    button.addEventListener('click', run);
    actions.appendChild(button);
  };
  if (state.since !== 'all') add('All time', () => { state.since = 'all'; reloadPosts(); });
  if (filtersOn()) add('Reset filters', resetFilters);
  if (actions.childNodes.length) box.appendChild(actions);
  return box;
}

const rankingItems = $('f-ranking-items');

// Top posts are saved with the ranking X showed them under (window, metric, country). The filter
// offers the rankings the host has saved, so it only shows on that page and once one exists.
function renderRankings(list) {
  $('rank-row').hidden = !list.length;
  const key = list.join('\n');
  if (key === state.rankingsKey) return;
  state.rankingsKey = key;
  rankingItems.textContent = '';
  rankingItems.appendChild(selectItem('all', 'All rankings', 'Ranking'));
  for (const name of list) rankingItems.appendChild(selectItem(name, name));
}

function renderPosts(reply) {
  renderRankings(Array.isArray(reply.contexts) ? reply.contexts.map(String) : []);
  // A saved ranking that is gone falls back to all rankings.
  if (!reply.context && state.ranking !== 'all') state.ranking = 'all';
  syncFilters();
  const rows = Array.isArray(reply.rows) ? reply.rows : [];
  const stats = reply.stats || {};
  $('s-total').textContent = fmtNum(reply.total);
  $('s-likes').textContent = fmtNum(stats.median_likes);
  $('s-views').textContent = fmtNum(stats.median_views);
  $('s-rate').textContent = fmtPct(stats.rate);
  const total = num(reply.total) || 0;
  $('posts-live').textContent = total + (total === 1 ? ' post' : ' posts');
  renderPostList('posts-list', rows, state.lead === 'auto' ? reply.by : state.lead, emptyPosts());
  $('posts-more').hidden = rows.length >= (num(reply.total) || 0) || rows.length >= MAX_ROWS;
}

// A row opens the saved posts for its term. A row with nothing saved (outside: true) has only
// X itself to offer, so it is a link to X's search instead.
function termRow(title, sub, badge, quiet, { value, outside } = {}) {
  const row = el(outside ? 'a' : 'button', 'row');
  if (outside) {
    row.href = 'https://x.com/search?q=' + encodeURIComponent(title);
    row.target = '_blank';
    row.rel = 'noopener noreferrer';
    row.title = 'No saved posts. Search X for ' + title;
  } else {
    row.type = 'button';
    row.title = 'Search saved posts for ' + title;
    row.addEventListener('click', () => goSearch(title));
  }
  const tag = el('span', 'badge', badge);
  if (quiet) tag.dataset.quiet = '';
  row.appendChild(tag);
  const main = el('span', 'row-main');
  main.appendChild(el('span', 'row-title', title));
  main.appendChild(el('span', 'row-sub', sub));
  row.appendChild(main);
  if (value) row.appendChild(el('span', 'row-value', value));
  row.appendChild(icon(outside ? 'external' : 'chevron'));
  return row;
}

const TREND_PREVIEW = 8;

const TREND_SORTS = {
  seen: (a, b) => (num(b.seen) || 0) - (num(a.seen) || 0) || (num(b.last) || 0) - (num(a.last) || 0),
  rank: (a, b) => (num(a.best) ?? Infinity) - (num(b.best) ?? Infinity) || (num(b.seen) || 0) - (num(a.seen) || 0),
  last: (a, b) => (num(b.last) || 0) - (num(a.last) || 0)
};

// Rising terms arrive fastest-rising first; the other orders keep that as the tie-break.
const RISING_SORTS = {
  posts: (a, b) => (num(b.posts) || 0) - (num(a.posts) || 0),
  authors: (a, b) => (num(b.authors) || 0) - (num(a.authors) || 0),
  new: (a, b) => (num(a.prior) ? 1 : 0) - (num(b.prior) ? 1 : 0)
};

function selectItem(value, text, label) {
  const node = el('ui-select-item', null, text);
  node.setAttribute('value', value);
  if (label) node.setAttribute('label', label);
  node.appendChild(document.createElement('ui-select-item-indicator'));
  return node;
}

const contextItems = $('r-context-items');

// The Home-tab filter offers the tabs the host saw. With fewer than two there is nothing to choose.
function renderContexts(list) {
  const key = list.join('\n');
  if (key === state.contextsKey) return;
  state.contextsKey = key;
  contextItems.textContent = '';
  contextItems.appendChild(selectItem('all', 'All tabs', 'Tab'));
  for (const name of list) contextItems.appendChild(selectItem(name, name));
  $('r-context').hidden = list.length < 2;
}

// Puts the Rising filters in step with state.
function syncRising() {
  setControl('r-kind', 'ui-select', state.risingKind);
  setControl('r-context', 'ui-select', state.risingContext);
  $('r-kind').toggleAttribute('data-active', state.risingKind !== 'all');
  $('r-context').toggleAttribute('data-active', state.risingContext !== 'all');
}

// The text filter and both sorts run here, on rows the panel already holds.
function renderTrends(reply) {
  state.trendReply = reply;
  const needle = state.tq.toLowerCase();
  const has = (...texts) => !needle || texts.some((t) => String(t || '').toLowerCase().includes(needle));

  renderContexts(Array.isArray(reply.contexts) ? reply.contexts.map(String) : []);
  // A saved tab that is gone from the window falls back to all tabs.
  if (!reply.context && state.risingContext !== 'all') state.risingContext = 'all';
  syncRising();

  const rising = (Array.isArray(reply.rising) ? reply.rising : []).filter((r) => has(termLabel(r.term)));
  if (RISING_SORTS[state.risingSort]) rising.sort(RISING_SORTS[state.risingSort]);
  const narrowed = needle || state.risingKind !== 'all' || state.risingContext !== 'all';
  // "new" only says something when some topics have history; in the first week every one is new.
  const someOld = rising.some((r) => num(r.prior));
  $('rising-meta').textContent = rising.length ? String(rising.length) : '';
  fill(
    $('rising-list'),
    rising.map((r) => {
      const posts = num(r.posts) || 0;
      const prior = num(r.prior) || 0;
      const authors = num(r.authors) || 0;
      const sub = posts + ' posts' + (authors ? ' by ' + authors + ' authors' : '') + (prior ? ' · up from ' + prior : someOld ? ' · new' : '');
      return termRow(termLabel(r.term), sub, fmtNum(posts), false);
    }),
    narrowed ? 'No rising topic matches' : 'No rising topics yet'
  );

  const all = (Array.isArray(reply.trends) ? reply.trends : [])
    .filter((t) => has(t.name, t.category))
    .sort(TREND_SORTS[state.trendSort] || TREND_SORTS.seen);
  const trends = state.trendsAll ? all : all.slice(0, TREND_PREVIEW);
  const more = $('trend-more');
  more.hidden = all.length <= TREND_PREVIEW;
  more.textContent = state.trendsAll ? 'Show fewer' : 'Show all ' + all.length;
  $('trend-meta').textContent = String(all.length);
  fill(
    $('trend-list'),
    trends.map((t) => {
      const best = num(t.best);
      const seen = num(t.seen) || 0;
      const posts = num(t.posts) || 0;
      const sub = [clean(t.category), 'seen ' + seen + '×', fmtClock(t.last)];
      return termRow(t.name || '—', sub.filter(Boolean).join(' · '), best === null ? '–' : '#' + best, best === null,
        { value: posts ? posts + (posts === 1 ? ' post' : ' posts') : '', outside: !posts });
    }),
    needle ? 'No trend matches' : 'No trends seen in this window'
  );
}

function renderPage(health) {
  const h = health && typeof health === 'object' ? health : {};
  $('p-surface').textContent = SURFACES[h.surface] || h.surface || '—';
  $('p-drawn').textContent = fmtNum(h.drawn);
  $('p-saved').textContent = fmtNum(h.saved);
  $('p-failed').textContent = fmtNum(h.failed);
  $('p-failed').dataset.tone = (num(h.failed) || 0) > 0 ? 'bad' : '';
}

function cell(text, tone) {
  const node = el('span', null, text);
  node.setAttribute('role', 'cell');
  if (tone) node.dataset.tone = tone;
  return node;
}

function renderCapture(reply) {
  const table = $('health');
  table.textContent = '';
  const health = Array.isArray(reply.health) ? reply.health : [];
  if (!health.length) {
    table.appendChild(el('div', 'empty', 'Nothing saved today'));
  } else {
    const headRow = el('div', 'tr th');
    headRow.setAttribute('role', 'row');
    for (const label of ['Page', 'Drawn', 'Saved', 'Skipped', 'Failed']) {
      const th = el('span', null, label);
      th.setAttribute('role', 'columnheader');
      headRow.appendChild(th);
    }
    table.appendChild(headRow);
    for (const h of health) {
      const row = el('div', 'tr');
      row.setAttribute('role', 'row');
      row.appendChild(cell(SURFACES[h.surface] || h.surface || 'Other'));
      row.appendChild(cell(fmtNum(h.drawn)));
      row.appendChild(cell(fmtNum(h.saved)));
      row.appendChild(cell(fmtNum(h.skipped), (num(h.skipped) || 0) > 0 ? '' : 'quiet'));
      row.appendChild(cell(fmtNum(h.failed), (num(h.failed) || 0) > 0 ? 'bad' : 'quiet'));
      table.appendChild(row);
    }
  }

  const totals = reply.totals || {};
  const facts = [
    ['Posts', fmtNum(totals.posts)],
    ['Sightings', fmtNum(totals.sightings)],
    ['Trends', fmtNum(totals.trends)],
    ['Author profiles', fmtNum(totals.authors)],
    ['File size', fmtBytes(reply.db_bytes)]
  ];
  const dl = $('db-facts');
  dl.textContent = '';
  for (const [label, value] of facts) {
    const row = el('div');
    row.appendChild(el('dt', null, label));
    row.appendChild(el('dd', null, value));
    dl.appendChild(row);
  }

  const recent = Array.isArray(reply.recent) ? reply.recent : [];
  fill(
    $('recent'),
    recent.map((r) => {
      const row = el('div', 'row');
      const main = el('span', 'row-main');
      main.appendChild(el('span', 'row-title', '@' + (handle(r) || 'unknown')));
      main.appendChild(el('span', 'row-sub', clean(r.text).replace(/\s+/g, ' ') || '(no text)'));
      row.appendChild(main);
      row.appendChild(el('span', 'tag', SURFACES[r.surface] || r.surface || 'Other'));
      row.appendChild(el('span', 'row-value', fmtClock(r.seen_at)));
      return row;
    }),
    'Nothing saved yet'
  );
}

const RENDER = { today: renderToday, posts: renderPosts, trends: renderTrends, capture: renderCapture };

// ---- data ----------------------------------------------------------------

function request() {
  if (state.post) return { name: 'post', id: state.post };
  if (state.tab === 'posts') {
    return { name: 'posts', by: state.by, dir: state.dir, since: state.since, q: state.q,
      kind: state.kind, format: state.format, surface: state.surface,
      context: state.ranking === 'all' ? '' : state.ranking, limit: state.limit };
  }
  if (state.tab === 'trends') {
    const pick = (value) => (value === 'all' ? '' : value);
    return { name: 'trends', since: state.trendSince, kind: pick(state.risingKind), context: pick(state.risingContext) };
  }
  if (state.tab === 'capture') return { name: 'capture' };
  return { name: 'overview' };
}

let seq = 0;

async function load(showBusy) {
  if (document.visibilityState !== 'visible') return;
  const mine = ++seq;
  const tab = state.post ? 'post' : state.tab;
  if (showBusy) $('refresh').dataset.busy = '';
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'query', ...request() });
    if (mine !== seq) return;
    if (!reply || reply.ok !== true) throw new Error((reply && reply.error) || 'Host not installed. Run install.sh.');
    state.lastCapture = reply.last_capture;
    state.sync = reply.sync || null;
    state.update = reply.update || null;
    renderUpdate();
    renderFailBadge(reply.failed_today);
    showError(null);
    // Skip the redraw when nothing changed, so open rows and hover states stay put.
    const fingerprint = JSON.stringify(tab === 'post' ? [reply.row, reply.readings] : reply);
    if (state.last[tab] !== fingerprint) {
      state.last[tab] = fingerprint;
      (tab === 'post' ? renderPost : RENDER[tab])(reply);
    }
  } catch (e) {
    if (mine === seq) showError((e && e.message) || String(e));
  } finally {
    if (mine === seq) delete $('refresh').dataset.busy;
  }
}

const SAVED = ['tab', 'by', 'lead', 'dir', 'since', 'kind', 'format', 'surface', 'ranking', 'trendSince', 'trendSort', 'trendsOpen',
  'risingSort', 'risingKind', 'risingContext'];

function remember() {
  try {
    chrome.storage.local.set({ panel: Object.fromEntries(SAVED.map((key) => [key, state[key]])) });
  } catch (e) {}
}

async function setControl(id, tag, value) {
  await customElements.whenDefined(tag);
  $(id).value = value;
}

const FILTERS = { 'f-kind': 'kind', 'f-format': 'format', 'f-surface': 'surface', 'f-ranking': 'ranking' };

// Puts the filter selects in step with state: values, and which ones are narrowing the list.
function syncFilters() {
  for (const [id, key] of Object.entries(FILTERS)) {
    setControl(id, 'ui-select', state[key]);
    $(id).toggleAttribute('data-active', state[key] !== 'all');
  }
  // The search field has its own clear button, so this one covers the filters only.
  $('clear').hidden = !filtersOn();
}

// Puts the Posts controls in step with state: values, which filters are on, and the sort arrow.
function syncPosts() {
  $('q').value = state.q;
  $('q').closest('.search').toggleAttribute('data-filled', state.q !== '');
  syncFilters();
  setControl('sort', 'ui-select', state.by);
  setControl('show', 'ui-select', state.lead);
  $('show').toggleAttribute('data-on', state.lead !== 'auto');
  setControl('since', 'ui-segmented-control', state.since);
  const asc = state.dir === 'asc';
  const label = state.by === 'new' ? (asc ? 'Oldest first' : 'Newest first') : asc ? 'Lowest first' : 'Highest first';
  $('dir').textContent = '';
  $('dir').appendChild(icon(asc ? 'up' : 'down'));
  $('dir').title = label;
  $('dir').setAttribute('aria-label', label);
}

// Opens the Posts tab on a fresh view: no search and no filters, except what the patch sets.
function showPosts(patch) {
  Object.assign(state, { q: '', kind: 'all', format: 'all', surface: 'all', ranking: 'all', limit: PAGE }, patch);
  state.q = String(state.q || '').trim();
  syncPosts();
  state.tab = 'posts';
  setControl('tabs', 'ui-tabs', 'posts');
  remember();
  load(true);
}

// A topic or trend counts posts by when they were saved, so its search is not cut by post date.
function goSearch(term) {
  showPosts({ q: term, since: 'all' });
}

function reloadPosts() {
  // A ranking belongs to the top posts page; leaving that page drops it.
  if (state.surface !== 'top_posts') state.ranking = 'all';
  state.limit = PAGE;
  syncPosts();
  remember();
  load(true);
}

// ---- events --------------------------------------------------------------

$('tabs').addEventListener('valuechange', (event) => {
  const value = event.detail && event.detail.value;
  if (!RENDER[value] || value === state.tab) return;
  state.tab = value;
  remember();
  load(true);
});

function bindChoice(id, key, changed) {
  $(id).addEventListener('valuechange', (event) => {
    const value = event.detail && event.detail.value;
    if (!value || value === state[key]) return;
    state[key] = value;
    changed();
  });
}

function reloadTab() {
  remember();
  load(true);
}

bindChoice('sort', 'by', reloadPosts);
// The shown number changes how rows are drawn, not which rows come back, so the list is redrawn in place.
bindChoice('show', 'lead', () => {
  syncPosts();
  remember();
  if (state.last.posts) renderPosts(JSON.parse(state.last.posts));
});
bindChoice('since', 'since', reloadPosts);
for (const [id, key] of Object.entries(FILTERS)) bindChoice(id, key, reloadPosts);
bindChoice('trend-since', 'trendSince', reloadTab);
function redrawTrends() {
  remember();
  if (state.trendReply) renderTrends(state.trendReply);
}

bindChoice('trend-sort', 'trendSort', redrawTrends);
bindChoice('rising-sort', 'risingSort', redrawTrends);
bindChoice('r-kind', 'risingKind', () => {
  syncRising();
  reloadTab();
});
bindChoice('r-context', 'risingContext', () => {
  syncRising();
  reloadTab();
});

$('trends-fold').addEventListener('openchange', (event) => {
  state.trendsOpen = !!(event.detail && event.detail.value);
  remember();
});

$('dir').addEventListener('click', () => {
  state.dir = state.dir === 'asc' ? 'desc' : 'asc';
  reloadPosts();
});

$('clear').addEventListener('click', resetFilters);

$('posts-more').addEventListener('click', () => {
  state.limit = Math.min(state.limit + PAGE, MAX_ROWS);
  load(true);
});

// A search box reports typing through the input and clearing through its ui-input wrapper.
function bindSearch(id, changed) {
  let timer = null;
  const input = $(id);
  const onInput = () => {
    input.closest('.search').toggleAttribute('data-filled', input.value !== '');
    clearTimeout(timer);
    timer = setTimeout(() => changed(input.value.trim()), 250);
  };
  input.addEventListener('input', onInput);
  input.closest('ui-input').addEventListener('valuechange', onInput);
}

bindSearch('q', (q) => {
  if (q === state.q) return;
  state.q = q;
  reloadPosts();
});

bindSearch('tq', (q) => {
  if (q === state.tq) return;
  state.tq = q;
  if (state.trendReply) renderTrends(state.trendReply);
});

$('refresh').addEventListener('click', () => load(true));

// Only the panel's X tab is reloaded, and only when this button is clicked.
$('refresh-tab').addEventListener('click', () => {
  const id = state.captureTab;
  if (id === null) return;
  try {
    Promise.resolve(chrome.tabs.reload(id)).catch(() => {});
  } catch (e) {}
});

// On success the extension reloads itself, which closes this panel.
$('update').addEventListener('click', async () => {
  if (state.updating) return;
  state.updating = true;
  renderUpdate();
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'update' });
    if (!reply || reply.ok !== true) throw new Error((reply && reply.error) || 'Update failed');
  } catch (e) {
    showError((e && e.message) || String(e));
  } finally {
    state.updating = false;
    renderUpdate();
  }
});

// A new active tab, a navigation, or a reload each get the same check.
chrome.tabs.onActivated.addListener(() => checkCapture());
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo && changeInfo.status === 'complete') checkCapture();
});

$('pv-acts').appendChild(Object.assign(openLink(''), { id: 'pv-open' }));
$('pv-acts').appendChild(Object.assign(copyButton(() => state.postText || ''), { id: 'pv-copy' }));
$('pv-back').addEventListener('click', closePost);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.post) closePost();
});
$('trend-more').addEventListener('click', () => {
  state.trendsAll = !state.trendsAll;
  if (state.trendReply) renderTrends(state.trendReply);
});

// Continues Today's list: same sort, order and window.
$('see-all').addEventListener('click', () => showPosts({ by: 'speed', dir: 'desc', since: '24h' }));

// Captures arrive in bursts while a page scrolls. The tab or the open post reloads quietly once the
// burst settles, and it is only redrawn when the reply changed.
let refreshTimer = 0;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => load(false), 800);
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.theme) applyTheme(changes.theme.newValue);
  if (changes.pageHealth) {
    renderPage(changes.pageHealth.newValue);
    refreshSoon();
  }
  if (changes.lastError) {
    const value = changes.lastError.newValue;
    if (value && value.message) showError(value.message);
    else load(false);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load(false);
});

// Today and Capture follow the feed closely; the ranked lists only need a slower refresh.
let tick = 0;
setInterval(() => {
  tick += 1;
  renderStatus();
  checkCapture();
  if (state.post || state.tab === 'today' || state.tab === 'capture' || tick % 3 === 0) load(false);
}, 10000);

// ---- start ---------------------------------------------------------------

async function start() {
  try {
    const session = await chrome.storage.session.get(['theme', 'pageHealth', 'lastError']);
    applyTheme(session.theme);
    renderPage(session.pageHealth);
    if (session.lastError && session.lastError.message) showError(session.lastError.message);
  } catch (e) {}
  try {
    const saved = (await chrome.storage.local.get('panel')).panel || {};
    // A saved value is used only when its control still offers it.
    const offers = (id, value) => typeof value === 'string' && !!$(id).querySelector('[value="' + CSS.escape(value) + '"]');
    if (RENDER[saved.tab]) state.tab = saved.tab;
    if (saved.dir === 'asc') state.dir = 'asc';
    if (saved.trendsOpen === true) state.trendsOpen = true;
    // The Home tabs and the rankings are only known once the host replies, which also checks these values.
    if (typeof saved.risingContext === 'string' && saved.risingContext) state.risingContext = saved.risingContext;
    if (typeof saved.ranking === 'string' && saved.ranking) state.ranking = saved.ranking;
    for (const [id, key] of [['sort', 'by'], ['show', 'lead'], ['since', 'since'], ['trend-since', 'trendSince'], ['trend-sort', 'trendSort'],
      ['rising-sort', 'risingSort'], ['r-kind', 'risingKind'], ...Object.entries(FILTERS)]) {
      if (offers(id, saved[key])) state[key] = saved[key];
    }
  } catch (e) {}
  setControl('tabs', 'ui-tabs', state.tab);
  setControl('sort', 'ui-select', state.by);
  setControl('since', 'ui-segmented-control', state.since);
  setControl('trend-since', 'ui-segmented-control', state.trendSince);
  setControl('trend-sort', 'ui-segmented-control', state.trendSort);
  setControl('rising-sort', 'ui-select', state.risingSort);
  customElements.whenDefined('ui-collapsible').then(() => {
    $('trends-fold').open = state.trendsOpen;
  });
  syncRising();
  syncPosts();
  renderStatus();
  checkCapture();
  load(true);
}

start();
