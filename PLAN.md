# X-Port plan

Approved 2026-11-29.

## Goal

Save the posts and trends I see on X into one small local database. Each morning one command gives an LLM enough to name about 5 good topics in under a minute.

A skill ships with it (see "Skill"). It reviews the data, writes new posts by type, and rewrites top performers.

## First principles

- **Outcome:** topic ideas backed by real numbers from my own feed. Not an archive of X.
- **Hard constraint:** X must have no signal that this exists. X can see two things: requests to its servers, and whatever its page code can observe. So X-Port makes no requests and touches nothing the page can observe.
- **Fact (tested live 2026-11-29):** the drawn page carries post ID, time, text, language, verified mark and exact counts for replies, reposts, likes, bookmarks and views. Trends are drawn with rank and category.
- **Fact:** X sends about 7.7 KB per post. A trimmed row is about 0.5 KB.
- **Deleted requirements:** follower counts on every post, media, raw response storage, a background server, a dashboard, an MCP server, embeddings, sync, auto-delete, a build step.
- **Most likely thing to break:** X changes its page markup. The health counters in `xport status` show this the same day.

## Invisible rules

The extension never breaks these.

1. No requests to X. No fetches, no API calls.
2. No scrolling, clicking or opening anything. I may scroll and click myself, or with other tools. This extension only records.
3. Sealed-off content script only. No script in the page's own context. No patched browser functions.
4. No changes to the page. No added elements, attributes, classes or styles.
5. No `web_accessible_resources`, so a page cannot probe for the extension.
6. No local web server or open port.
7. Runs on `x.com` only. DMs are never read.

All UI lives in Chrome's side panel and the toolbar icon. Both sit outside the page.

## What gets captured

**Posts.** Every post X draws, on any page: home, search, post pages, profiles, top posts (`/i/jf/creators/inspiration/top_posts`), bookmarks, lists, communities. Replies are posts and are saved the same way, linked to their thread on post pages.

X only draws posts near the screen. A post is saved when drawn, with `on_screen = 0`. It flips to `1` when it enters the screen. Posts X has loaded but not drawn cannot be reached without breaking rule 3.

**Trends.** Trending tab, Explore headlines and the "What's happening" sidebar. Each is a timed snapshot.

**Authors.** Follower count, following count and bio, only when I open a profile.

**Skipped.** Ads, notifications, Spaces, my analytics page, media files.

**Pages differ.** One extractor reads stable `data-testid` markers. Every field is optional. Each page type is checked live before the build is called done, and failures are counted per page type.

## Data

File: `~/Library/Application Support/X-Port/xport.db` (SQLite, WAL mode). Outside the repo.

```sql
posts(
  id TEXT PRIMARY KEY, author TEXT, author_name TEXT, verified INTEGER,
  text TEXT, text_cut INTEGER,            -- 1 = "Show more" was present
  lang TEXT, created_at INTEGER,          -- unix seconds
  kind TEXT,                              -- post | reply | quote
  thread_id TEXT, reply_to TEXT,          -- thread root id; "Replying to" handles
  quote_author TEXT, quote_text TEXT,
  links TEXT, media TEXT,                 -- link domains; photo/video/gif flags
  bookmarked INTEGER,
  first_seen INTEGER, last_seen INTEGER,
  replies INTEGER, reposts INTEGER, likes INTEGER, bookmarks INTEGER, views INTEGER
)
sightings(post_id, seen_at, surface, context, on_screen, reposted_by,
          replies, reposts, likes, bookmarks, views)
trends(seen_at, surface, rank, name, category, detail)
authors(handle PRIMARY KEY, name, verified, followers, following, bio, updated_at)
health(day, surface, drawn, saved, skipped, failed)
posts_fts  -- FTS5 over text, quote_text, author
```

`surface` is one of `home, search, post, profile, top_posts, bookmarks, likes, list, community, explore, other`. `context` holds the search words, profile handle, post ID, home tab, or top posts ranking. The top posts page keeps its filters out of the URL, so the ranking is read from the selected buttons and saved as window, metric and country: `24h · likes · USA`.

**Upsert rules.**

- A post row is always updated with the newest text and counts. A cut-off text never replaces a full one.
- A new `sightings` row is added when the post is new to that surface and context, or when 30 minutes have passed and the counts changed. Otherwise the latest row is updated in place.
- A trend gets one row per name and surface per 30 minutes.

**Size.** About 0.5 KB per post all-in. At 1,000 to 2,000 posts a day that is under 400 MB a year. Nothing is deleted automatically.

## How data moves

```
content script  ->  background  ->  Chrome native messaging  ->  host/xport.ts  ->  SQLite
side panel      ->  background  ->  Chrome native messaging  ->  host/xport.ts  (read)
```

The content script batches every 5 seconds. Chrome starts the host for each message and it exits after replying. Nothing stays running.

**Messages (JSON, Chrome's 4-byte length prefix).**

- `{type:"ingest", posts:[...], trends:[...], authors:[...], health:[{surface,drawn,saved,skipped,failed}]}` -> `{ok:true, today:<posts first seen today>}`
- `{type:"query", name:"panel"}` -> `{ok:true, today:{posts,trends}, last_capture, db_bytes, top:[...], trends:[...], recent:[...], health:[...]}`
- Any error -> `{ok:false, error:"..."}`

**Fixed IDs.**

- Extension ID: `mdandgpabfjddaadkaacknhdcbgpjmao` (pinned by `key` in `manifest.json`).
- Native host name: `dev.xport.host`.
- Chrome starts hosts with a bare PATH, so `install.sh` writes a wrapper with the absolute Bun path.

## Command line

One tool, `xport`. Output is compact text made for an LLM. `--json` gives JSON. Shared filters: `--since 24h|7d`, `--limit`, `--surface`, `--author`, `--lang`, `--kind`, `--min-likes`.

| Command | What it gives |
|---|---|
| `xport today` | Digest: fastest posts, trends seen, searches I ran, rising terms |
| `xport top` | Posts ranked by `--by speed\|likes\|views\|rate\|lift` |
| `xport search <words>` | Full-text search with the shared filters |
| `xport topics` | Rising phrases, words, hashtags and link domains against the prior 7 days. A topic needs 2 or more authors (3 for a single word), counts only a post's own text, and prefers phrases. `--context AI` follows one Home tab |
| `xport author <handle>` | That author's saved posts and their normal numbers |
| `xport thread <id>` | A post and its saved replies |
| `xport trends` | Trend history, with how often each was seen |
| `xport sql "<query>"` | Read-only SQL |
| `xport status` | Counts, file size, last capture, failures by page type |
| `xport schema` | Tables and columns |
| `xport prune --older-than 180d` | Manual delete, asks first |

**Ranking terms.**

- `speed`: likes per hour at the time I saw it.
- `rate`: likes per view, for posts with 1,000 or more views.
- `lift`: likes against the same author's median over their other saved posts. Needs 3 or more.

## Side panel

Opens from the toolbar icon. Follows X's current theme: the content script reads the page's background, text and accent colors and the panel maps them onto its own tokens.

Four tabs, each with its own host query (`overview`, `posts`, `trends`, `capture`):

- **Today.** Posts, authors and trends saved today, plus the all-time total. Posts saved per hour. Rising terms from the last 24 hours as chips that open a search. The three fastest posts written in the last 24 hours (likes per hour when first saved); "See all" opens Posts on the same sort and window. Where posts were saved from.
- **Posts.** Search, filters (type, format, page seen on; with Top posts chosen, also the ranking it was seen under), sort (speed, likes, views, replies, reposts, bookmarks, like rate, lift, newest; either direction) and window by post date (24h, 7d, 30d, all). They all apply together. `@handle` in the search narrows to one author, and so does clicking a handle. A summary above the list covers every match: count, median likes, median views, like rate. A row opens to show "Open on X" and "Copy text". An empty result offers "All time" and "Reset filters" when either would widen it.
- **Trends.** Terms rising in the feed come first: up to 30, sorted by fastest rising, most posts, most authors or new first, and narrowed by kind (phrase, word, hashtag, cashtag, link) or by Home tab. X trends seen sit below in a section that starts closed and remembers if it was opened; they sort by times seen, best rank or latest. One filter box covers both lists and matches trend categories too. The window is 24h or 7d. A rising term opens a search of saved posts. A trend shows how many saved posts mention it and opens that search; a trend with none links to X's own search in a new tab, the same way "Open on X" does.
- **Capture.** This page (type, drawn, saved, failed), today's results by page type, database size, latest saves.

The status bar shows whether capture is live and when it last saved. Selected controls and the main button use the text colour, not the accent, and accent-coloured text is mixed toward the text colour, so both stay readable under any X theme.

Read-only. Components come from UI SDK `@ui-sdk/web@0.1.0-beta.20`, copied into `extension/vendor/` because extensions cannot load remote scripts. The toolbar icon shows today's post count.

## Files

```
extension/
  manifest.json     MV3: content script on x.com, nativeMessaging, sidePanel, storage
  parse.js          pure helpers: counts label, URL to surface, link to ID
  content.js        observers, extraction, 5-second batches
  background.js     relays to the host, sets the badge, opens the panel
  panel.html  panel.js  panel.css
  vendor/           pinned UI SDK files
host/
  xport.ts          native host and command line tool, bun:sqlite, no packages
  xport.test.ts
extension/parse.test.js
install.sh          writes the native host manifest and wrapper, links `xport` into ~/.local/bin
README.md
```

Plain JavaScript, no build step. Bun for the host.

## Build order

1. **Host and command line.** Schema, ingest with the upsert rules, every command, tests, `install.sh`.
2. **Extension.** Capture, relay, side panel.
3. **Live check.** Load the extension, browse each page type once, confirm rows and zero failures in `xport status`.

## Done means

- `bun test` passes.
- Each page type above saves posts with correct counts when checked against the screen.
- `xport today` prints a digest from real captures.
- The page's markup is unchanged with the extension on.

## Skill (built 2026-11-29)

Name `x-port`. Lives in the repo at `.agents/skills/x-port/` and is linked into `~/.agents/skills/x-port` by `install.sh`.

**Sources.** Writing guidance comes from X only: the open-source ranking code (`xai-org/x-algorithm`) and X's own help and rules pages. Nothing local shapes a draft: no voice file, no other writing skills, no rules learned from captured posts. Captured posts supply topics and examples only.

```
.agents/skills/x-port/
  SKILL.md                sources, which job, rules, output
  references/
    algorithm.md          action weights and mechanics, with file refs, commit and check date
    x-rules.md            X's rules on engagement asks, originality, spam, rewards
    formats.md            limits and post types
    writing.md            post types, X's craft guidance, write / rewrite / check steps
    data.md               xport commands, tables, ranking terms, brief and study steps
  scripts/
    algo-weights.ts       re-reads the weights from GitHub and shows what changed
    weights.json          saved snapshot of the parameters
```

**Jobs.**

| Job | What it does | Needs captured data |
|---|---|---|
| brief | About 5 topics for today, each with post IDs and numbers | Yes |
| study | Why a post or author did well: type, ratios, lift | Yes |
| write | A new post in a chosen type, 3 options | No |
| rewrite | Same idea as a top performer, built again from scratch with my own view | No |
| check | A draft against X's rules and the action it aims at | No |

**Rules.**

- Drafts only. It never posts.
- It asks for my own angle before drafting, because X counts a post as original only when it carries my view.
- No line tells readers to like, reply, repost, bookmark or follow. X's rewards rules ban it.
- Only facts I gave or that a captured post shows. Unverified ones are flagged.
- No draft gets a score. The weights apply to predicted chances per viewer, not to counts.
- Every piece of advice is tagged code, official, observed or inference.

**Staying current.** The weights are live parameters. When the check date in `algorithm.md` is over 30 days old, the skill runs `bun scripts/algo-weights.ts` and reports changes first.

## Not in v1

Media, my analytics page, LLM calls inside the extension, sync, auto-delete, non-English X interface (count labels are read in English).
