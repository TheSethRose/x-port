// bun test extension
import { test, expect } from 'bun:test';
import './parse.js';

const P = globalThis.XPortParse;

test('parseCounts reads a full label', () => {
  const c = P.parseCounts('397 replies, 16085 reposts, 230598 likes, 5795 bookmarks, 4251132 views');
  expect(c).toEqual({
    replies: 397,
    reposts: 16085,
    likes: 230598,
    bookmarks: 5795,
    views: 4251132
  });
});

test('parseCounts handles singular, commas and missing items', () => {
  const c = P.parseCounts('1 reply, 16,085 reposts, 2 likes');
  expect(c.replies).toBe(1);
  expect(c.reposts).toBe(16085);
  expect(c.likes).toBe(2);
  expect(c.bookmarks).toBe(0);
  // A post with reposts has been viewed, so views left out of the label are unknown, not zero.
  expect(c.views).toBe(null);
});

test('parseCounts treats a count missing from a real label as zero', () => {
  expect(P.parseCounts('1 reply, 64 views')).toEqual({
    replies: 1,
    reposts: 0,
    likes: 0,
    bookmarks: 0,
    views: 64
  });
});

test('parseCounts handles abbreviated and empty labels', () => {
  expect(P.parseCounts('12.3K views, 4 replies').views).toBe(12300);
  expect(P.parseCounts('')).toEqual({
    replies: null,
    reposts: null,
    likes: null,
    bookmarks: null,
    views: null
  });
  expect(P.parseCounts(null).likes).toBe(null);
});

test('parseAbbrevNumber', () => {
  expect(P.parseAbbrevNumber('12.3K')).toBe(12300);
  expect(P.parseAbbrevNumber('1.2M')).toBe(1200000);
  expect(P.parseAbbrevNumber('2B')).toBe(2000000000);
  expect(P.parseAbbrevNumber('1,234')).toBe(1234);
  expect(P.parseAbbrevNumber('42')).toBe(42);
  expect(P.parseAbbrevNumber('')).toBe(null);
  expect(P.parseAbbrevNumber(null)).toBe(null);
  expect(P.parseAbbrevNumber('abc')).toBe(null);
});

test('idFromHref', () => {
  expect(P.idFromHref('/elonmusk/status/1729041992312832')).toBe('1729041992312832');
  expect(P.idFromHref('/elonmusk/status/1729041992312832?s=20')).toBe('1729041992312832');
  expect(P.idFromHref('/elonmusk/status/1729041992312832/photo/1')).toBe('1729041992312832');
  expect(P.idFromHref('https://x.com/a/status/99')).toBe('99');
  expect(P.idFromHref('/elonmusk')).toBe(null);
  expect(P.idFromHref(null)).toBe(null);
});

test('surfaceFromUrl covers every surface', () => {
  const cases = [
    ['https://x.com/home', 'home'],
    ['https://x.com/', 'home'],
    ['https://x.com/search?q=ai&f=live', 'search'],
    ['https://x.com/elonmusk/status/1729041992312832', 'post'],
    ['https://x.com/i/jf/creators/inspiration/top_posts', 'top_posts'],
    ['https://x.com/i/bookmarks', 'bookmarks'],
    ['https://x.com/i/history', 'bookmarks'],
    ['https://x.com/i/history/likes', 'likes'],
    ['https://x.com/i/lists/12345', 'list'],
    ['https://x.com/i/communities/1493446837214187523', 'community'],
    ['https://x.com/somebody/communities', 'community'],
    ['https://x.com/explore', 'explore'],
    ['https://x.com/explore/tabs/trending', 'explore'],
    ['https://x.com/elonmusk', 'profile'],
    ['https://x.com/elonmusk/with_replies', 'profile'],
    ['https://x.com/elonmusk/media', 'profile'],
    ['https://x.com/elonmusk/followers', 'profile'],
    ['https://x.com/some_guy_1/likes', 'profile'],
    ['https://x.com/messages', 'other'],
    ['https://x.com/i/chat/123', 'other'],
    ['https://x.com/notifications', 'other'],
    ['https://x.com/settings/profile', 'other'],
    ['https://x.com/i/flow/login', 'other'],
    ['https://x.com/elonmusk/photo', 'profile']
  ];
  for (const [url, want] of cases) expect([url, P.surfaceFromUrl(url)]).toEqual([url, want]);
});

test('surfaceFromUrl survives bad input', () => {
  expect(P.surfaceFromUrl('not a url')).toBe('other');
  expect(P.surfaceFromUrl(null)).toBe('other');
});

test('contextFromUrl', () => {
  expect(P.contextFromUrl('https://x.com/search?q=ai+agents')).toBe('ai agents');
  expect(P.contextFromUrl('https://x.com/search?q=ai+agents&f=live')).toBe('ai agents [latest]');
  expect(P.contextFromUrl('https://x.com/search?f=live')).toBe(null);
  expect(P.contextFromUrl('https://x.com/elonmusk/status/123')).toBe('123');
  expect(P.contextFromUrl('https://x.com/elonmusk')).toBe('elonmusk');
  expect(P.contextFromUrl('https://x.com/i/lists/555')).toBe('555');
  expect(P.contextFromUrl('https://x.com/i/communities/777/joined')).toBe('777');
  expect(P.contextFromUrl('https://x.com/home')).toBe(null);
});

test('parseTrendLines: ranked trending tab cell', () => {
  const t = P.parseTrendLines(['1', '\u00b7', 'Sports \u00b7 Trending', 'Raiders', 'Trending with Browns, Mendoza']);
  expect(t).toEqual({ rank: 1, name: 'Raiders', category: 'Sports', detail: 'Browns, Mendoza' });
});

test('parseTrendLines: sidebar cell', () => {
  const t = P.parseTrendLines(['Politics \u00b7 Trending', 'Poland']);
  expect(t).toEqual({ rank: null, name: 'Poland', category: 'Politics', detail: null });
});

test('parseTrendLines: trending in a place', () => {
  const t = P.parseTrendLines(['Trending in United States', 'Corley']);
  expect(t).toEqual({ rank: null, name: 'Corley', category: 'Trending in United States', detail: null });
});

test('parseTrendLines: rank with no category and empty input', () => {
  expect(P.parseTrendLines(['4', 'Ukraine'])).toEqual({ rank: 4, name: 'Ukraine', category: null, detail: null });
  expect(P.parseTrendLines([])).toEqual({ rank: null, name: null, category: null, detail: null });
  expect(P.parseTrendLines(null).name).toBe(null);
});

test('parseTrendLines: extra whitespace and blank lines', () => {
  const t = P.parseTrendLines(['  ', '2', '  \u00b7 ', 'Technology \u00b7 Trending', '  Rust ', '']);
  expect(t.rank).toBe(2);
  expect(t.category).toBe('Technology');
  expect(t.name).toBe('Rust');
});

test('rankingPart reads the top posts filter buttons', () => {
  expect(P.rankingPart('Last 24h')).toEqual({ group: 'window', value: '24h' });
  expect(P.rankingPart('Most Video Views')).toEqual({ group: 'metric', value: 'video views' });
  expect(P.rankingPart('\u{1F1FA}\u{1F1F8} USA')).toEqual({ group: 'country', value: 'USA' });
  expect(P.rankingPart('\u{1F1EC}\u{1F1E7}United Kingdom')).toEqual({ group: 'country', value: 'United Kingdom' });
  expect(P.rankingPart('6631 Replies. Reply')).toBe(null);
  expect(P.rankingPart('Most ' + 'x'.repeat(60))).toBe(null);
  expect(P.rankingPart(null)).toBe(null);
});

test('oddOneOut finds the one button drawn unlike the rest', () => {
  expect(P.oddOneOut(['blue', '', ''])).toBe(0);
  expect(P.oddOneOut(['grey', 'grey', 'blue', 'grey'])).toBe(2);
  expect(P.oddOneOut(['', '', 'blue'])).toBe(2);
  // Two unlike the rest (one still fading), none unlike, or too few to compare: no answer.
  expect(P.oddOneOut(['blue', 'pale', '', ''])).toBe(-1);
  expect(P.oddOneOut(['a', 'b', 'c'])).toBe(-1);
  expect(P.oddOneOut(['', '', ''])).toBe(-1);
  expect(P.oddOneOut(['blue', ''])).toBe(-1);
});

test('rankingContext needs the window and the metric', () => {
  expect(P.rankingContext('24h', 'likes', 'USA')).toBe('24h · likes · USA');
  expect(P.rankingContext('7d', 'video views', null)).toBe('7d · video views');
  expect(P.rankingContext(null, 'likes', 'USA')).toBe(null);
  expect(P.rankingContext('24h', null, 'USA')).toBe(null);
});

test('lockFlags treats a lock outside the author block as a protected quote', () => {
  // own locks, then every lock drawn in the article.
  expect(P.lockFlags(0, 0)).toEqual({ protected: 0, quote_protected: 0 });
  expect(P.lockFlags(1, 1)).toEqual({ protected: 1, quote_protected: 0 });
  expect(P.lockFlags(0, 1)).toEqual({ protected: 0, quote_protected: 1 });
  expect(P.lockFlags(1, 2)).toEqual({ protected: 1, quote_protected: 1 });
  // Nothing findable counts as unknown, which must fail safe: any lock anywhere is protected.
  expect(P.lockFlags(null, 1)).toEqual({ protected: 0, quote_protected: 1 });
  expect(P.lockFlags(undefined, undefined)).toEqual({ protected: 0, quote_protected: 0 });
});

test('pickPostText never takes a quoted text block as the post\'s own', () => {
  // One block, drawn after the quoted post's name block: the post has no text of its own.
  expect(P.pickPostText([false])).toEqual({ own: -1, quote: 0 });
  expect(P.pickPostText([true])).toEqual({ own: 0, quote: -1 });
  expect(P.pickPostText([true, false])).toEqual({ own: 0, quote: 1 });
  expect(P.pickPostText([false, false])).toEqual({ own: -1, quote: 0 });
  expect(P.pickPostText([true, true])).toEqual({ own: 0, quote: -1 });
  expect(P.pickPostText([])).toEqual({ own: -1, quote: -1 });
  expect(P.pickPostText(null)).toEqual({ own: -1, quote: -1 });
});

test('syncStatus shows nothing when sync is off or missing', () => {
  expect(P.syncStatus(undefined)).toBe(null);
  expect(P.syncStatus(null)).toBe(null);
  expect(P.syncStatus({})).toBe(null);
  expect(P.syncStatus({ configured: false, pending: 4, update_needed: true })).toBe(null);
  expect(P.syncStatus('synced')).toBe(null);
});

test('syncStatus asks for an update first', () => {
  expect(P.syncStatus({ configured: true, update_needed: true, pending: 9, last_pull: 1700000000 })).toEqual({
    text: 'Update needed',
    at: null
  });
});

test('syncStatus counts the rows waiting to upload', () => {
  expect(P.syncStatus({ configured: true, pending: 3 })).toEqual({ text: '3 to upload', at: null });
  expect(P.syncStatus({ configured: true, pending: '4', last_pull: 1700000000 }).text).toBe('4 to upload');
  expect(P.syncStatus({ configured: true, pending: 0 })).toEqual({ text: 'Synced', at: null });
});

test('syncStatus is synced when nothing is pending', () => {
  expect(P.syncStatus({ configured: true, pending: 0, last_pull: 1700000000 })).toEqual({
    text: 'Synced',
    at: 1700000000
  });
  expect(P.syncStatus({ configured: true, last_pull: null }).at).toBe(null);
});

test('captureState is none when there is no X tab to check', () => {
  expect(P.captureState(undefined, { ok: true })).toBe('none');
  expect(P.captureState(null, { ok: true })).toBe('none');
  expect(P.captureState({}, { ok: true })).toBe('none');
  expect(P.captureState({ status: 'complete' }, { ok: true })).toBe('none');
  // Another site's tab, or a tab whose URL the panel cannot read.
  expect(P.captureState({ url: 'https://example.com/', status: 'complete' }, { ok: true })).toBe('none');
  expect(P.captureState({ url: 'chrome://newtab/', status: 'complete' }, { ok: true })).toBe('none');
  // X itself draws its page over a while, so a loading tab is not judged.
  expect(P.captureState({ url: 'https://x.com/home', status: 'loading' }, { ok: true })).toBe('none');
});

test('captureState is ok when the page answers the ping', () => {
  expect(P.captureState({ url: 'https://x.com/home', status: 'complete' }, { ok: true })).toBe('ok');
  expect(P.captureState({ url: 'https://x.com/ana/status/1', status: 'complete' }, { ok: true, v: '1.1.0' })).toBe('ok');
});

test('captureState is stale on an X tab that does not answer', () => {
  expect(P.captureState({ url: 'https://x.com/home', status: 'complete' }, undefined)).toBe('stale');
  expect(P.captureState({ url: 'https://x.com/home', status: 'complete' }, null)).toBe('stale');
  expect(P.captureState({ url: 'https://x.com/home', status: 'complete' }, { ok: false })).toBe('stale');
  // A DM page runs the script too, so it must answer as well.
  expect(P.captureState({ url: 'https://x.com/messages', status: 'complete' }, {})).toBe('stale');
});
