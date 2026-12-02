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

The side panel may reload the X tab, only when the user clicks "Refresh tab".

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

## Pool sync

Approved 2026-12-01. Reverses two earlier cuts: "sync" and "a background server". Everything above still holds when no server is set up.

### Decisions

- Many people capture into one pool. Everyone reads the whole pool. Built for 100 people, starting with about 4.
- Capture stays local first. The extension, native host and local SQLite work as before.
- Each machine uploads its own captures and pulls down the last 30 days of the pool into the same tables. One merged view. The server keeps the full history.
- Each person has a token. The server records who sent each row. That is never sent to other people.
- Windows, Mac and Linux. Prebuilt programs, so contributors do not need Bun.
- The server runs on one machine behind a Cloudflare Tunnel at a subdomain. Moving it means copying one SQLite file and repointing the tunnel.

### Rule zero

With no `config.json`, no sync code runs and nothing differs from before. A sync failure never fails, delays or changes a capture or a query.

### Versions

The host `VERSION` constant and the `manifest.json` version are both `1.1.0`. `xport --version` prints it.

### Local data

Data folder per system. `XPORT_DB` still overrides the database path. `config.json` sits next to the database file.

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/X-Port` |
| Windows | `%APPDATA%\X-Port` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/x-port` |

Added by a migration that only adds columns and tables:

```
posts:     protected INTEGER, quote_protected INTEGER
sightings: sid TEXT (unique), mine INTEGER, dirty INTEGER
trends:    tid TEXT (unique), mine INTEGER, dirty INTEGER
authors:   protected INTEGER, dirty INTEGER
sync(key TEXT PRIMARY KEY, value TEXT)
pool_searches(term TEXT PRIMARY KEY, users INTEGER, last_seen INTEGER)
```

- `sid` and `tid` are random UUIDs made when the row is created.
- `mine = 1` is a row this machine captured. `mine = 0` came from the pool.
- `dirty` above 0 means the row still has to upload. It goes up by one on every change. A push clears it only if it still holds the value that was sent.
- Rows that exist before the migration get `sid` or `tid`, `mine = 1` and `dirty = 0`. They were captured before lock detection, so they never upload.
- An ingest message carrying `v` of `1.1.0` or newer (the extension version) creates rows with `dirty = 1`. Without `v`, rows get `dirty = 0`.
- The "latest row" lookups for the 30-minute rule in `ingestPost` and `ingestTrend` match only `mine = 1`. An in-place update sets `dirty = 1` again.
- The Capture tab's `recent`, `last_capture` and all `health` numbers use this machine's rows only.

### Upload filter

Applied by the client when it builds a push.

Never uploaded:

- Sightings of a post with `protected = 1` or `quote_protected = 1`.
- A post's text or quote fields when they were last set by a capture without `v`.
- Sightings with surface `community`.
- Authors with `protected = 1`.
- The fields `bookmarked` and `reposted_by`.

Rewritten:

- Surface `bookmarks` or `likes` becomes `other` with a null context.
- Context is kept only for `search`, `top_posts`, `explore`, and `home` when the tab is "For you" or "Following" (any letter case). Every other context becomes null.

### Wire protocol

The base URL defaults to `https://pool.seth-rose.dev`, saved into `config.json` by `xport connect`. HTTPS is required unless the host is `127.0.0.1` or `localhost`. Every request sends `Authorization: Bearer <token>` and `X-Xport-Version: <host version>`. Bodies are JSON. Every reply carries `min_version`.

`GET /v1/ping` returns `{ok:true, user:"<name>", min_version}`.

`POST /v1/push`

```
{ sightings: [{ sid, seen_at, surface, context, on_screen, replies, reposts, likes, bookmarks, views,
                post: { id, author, author_name, verified, text, text_cut, lang, created_at, kind, thread_id,
                        reply_to, quote_author, quote_text, links, media } }],
  trends:  [{ tid, seen_at, surface, rank, name, category, detail }],
  authors: [{ handle, name, verified, followers, following, bio, updated_at }],
  health:  [{ day, surface, drawn, saved, skipped, failed }] }
```

Reply: `{ok:true, accepted:{sightings:n, trends:n, authors:n}, rejected:[{id, reason}], min_version}`.

- Limits per request: 200 sightings, 200 trends, 50 authors, 1 MB body. The client sends several requests when it has more.
- The server saves by `(user, sid)` and `(user, tid)`, so a repeated push changes nothing.
- The client clears `dirty` for accepted and for rejected rows. A rejected row is never retried.
- `health` holds the client's rows for the last 2 local days on every push. The server replaces by `(user, day, surface)`.

`GET /v1/pull?after=<seq>&limit=<n, at most 2000>`

```
{ ok:true, next:<seq>, more:<bool>,
  posts:     [{ ...the post fields above, first_seen, last_seen, replies, reposts, likes, bookmarks, views }],
  sightings: [{ sid, post_id, seen_at, surface, context, on_screen, replies, reposts, likes, bookmarks, views }],
  trends:    [{ tid, seen_at, surface, rank, name, category, detail }],
  authors:   [{ handle, name, verified, followers, following, bio, updated_at }],
  searches:  [{ term, users, last_seen }],
  min_version }
```

- Rows are those with `seq` greater than `after`. `next` is chosen so the reply holds at most `limit` rows across the four tables. The client stores `next` and repeats while `more` is true.
- `sightings` and `trends` never include the caller's own rows. No reply carries a user ID.
- A sighting with surface `search` is sent with a null context.
- `searches` is sent only when `more` is false. It is the full list and replaces `pool_searches`.
- Rows last seen more than 30 days ago are never sent.
- The client stops a pull that sends more than `limit` rows, more than 16 MB, a `next` that does not move forward, or more than 200 pages in one run.
- The server gzips the reply when the client accepts it.

Errors use `{ok:false, error, min_version}`: 400 bad request, 401 bad token, 403 banned, 413 too large, 426 client too old, 429 rate limited (with `retry_after` seconds).

Applying a pull on the client:

- Posts follow the same field rules as ingest. A cut text never replaces a full one.
- Counts come from the pulled row when its `last_seen` is not older than the local one. `first_seen` is the smaller value and `last_seen` the larger.
- A pull never changes `bookmarked`, `protected` or `quote_protected`.
- A pull never changes a row with `mine = 1`. It never changes the text, quote or author fields of a post this machine captured itself.
- Sightings and trends are saved by `sid` and `tid` with `mine = 0` and `dirty = 0`.

### Server

`xport serve [--socket <path> | --port <n>] [--db <path>]`

- Default is a Unix socket `xport.sock` in the data folder with owner-only access. No port opens. `--port` binds `127.0.0.1` only.
- The server database defaults to `server.db` in the data folder. It is separate from the local capture database.
- `xport admin add-user <name>` prints a new token once: 32 random bytes as base64url. Only its SHA-256 hash is stored.
- `xport admin users` lists ID, name, status, created, last push and sighting count.
- `xport admin min-version <v>` sets the oldest client version the server accepts.

Tables: `users(id, name, token_hash, created_at, status)`, `posts` (the post fields plus `text_by`, `seq`), `sightings` (primary key `(user_id, sid)`, plus `received_at`, `seq`), `trends` (primary key `(user_id, tid)`, plus `seq`), `authors` (plus `updated_by`, `seq`), `health` (primary key `(user_id, day, surface)`, plus `client_version`), `meta(key, value)`.

Rules:

- `received_at` is the server's clock. `seen_at` is clamped between `created_at` and `received_at`.
- A post ID is digits only, at most 20 characters. For IDs of 10^13 or more, the creation time is `((id >> 22) + 1288834974657) / 1000`. A `created_at` more than 2 seconds away from that rejects the row. A missing `created_at` is filled in from the ID.
- Size caps: `text` and `quote_text` 30,000 characters, other strings 300, counts are whole numbers from 0 to 10^11. A row over a cap is rejected.
- Post text follows the local rule. `text_by` is the user whose upload set the current text.
- Post counts are those of the sighting with the newest `received_at`. `first_seen` is the smallest `seen_at` and `last_seen` the largest.
- At most 60 requests a minute per user, counted in memory.
- A user whose status is not `active` gets 403.
- Surfaces `community`, `bookmarks` and `likes` are rejected. A context outside the allowed list in "Upload filter" is saved as null.
- A post's `author` and `created_at` never change once set.
- Daily cap per user: 20,000 sightings, 5,000 trends, 2,000 authors. Past that the request gets 429.
- Every added or changed row gets the next `seq` from one counter.
- A search context is stored and never sent on a sighting. `searches` is the search contexts (trailing ` [latest]` removed, lower case, trimmed) that 3 or more active users ran in the last 7 days.

### Sync client

- `xport connect [url]` reads the token from stdin (hidden when typed), pings the server, then writes `config.json` with owner-only access: `{server, token}`. A missing `url` means the default `https://pool.seth-rose.dev`. `xport disconnect` deletes it. Neither runs while a sync holds the lease.
- `xport sync` pushes then pulls once, now. `--quiet` prints nothing.
- After the host has written its reply to an ingest or query message, it starts a detached `xport sync --quiet` when `config.json` exists and a step is due. A push is due 60 seconds after the last one when dirty rows exist. A pull is due 300 seconds after the last one.
- `today`, `top`, `search`, `topics`, `author`, `thread` and `trends` start the same detached sync when a step is due. They never wait on it and read local data only.
- One sync at a time: `sync.lock_until` is a 120 second lease.
- A failure sets `sync.next_try` to 300 seconds ahead and stores `sync.error`. Nothing retries before then.
- A 426 sets `sync.update_needed`. A 401 or 403 sets `sync.blocked` and stops sync until `xport connect` runs again.
- Requests time out after 10 seconds.
- After a pull finishes, pool sightings and trends older than 30 days are deleted. So are posts with no sightings left and a `last_seen` older than 30 days.
- `xport today` lists this machine's searches and the `pool_searches` terms.
- `xport status` and every panel query reply gain `sync: {configured, last_push, last_pull, pending, error, update_needed}`. `pending` is the count of dirty sightings.

### Extension

- A lock icon (`[data-testid="icon-lock"]`) in a post's name block sets `protected: 1`. A lock icon anywhere else inside the post sets `quote_protected: 1`. In a profile header it sets `protected: 1` on the author.
- Every ingest message carries `v`, the manifest version.
- The status bar shows sync state from the `sync` object: synced and when, waiting to upload, or "Update needed". It shows nothing new when `sync.configured` is false or `sync` is missing.

### Distribution

- `install.sh` covers Mac and Linux. `install.ps1` covers Windows, started by `install.cmd`.
- Each installer works in two layouts. In a repo checkout it runs the host through Bun, as before. In a release folder it uses the `xport` program next to it.
- Each registers the native host for every Chromium browser found, then asks only for a pool token and runs `xport connect`, which uses the built-in server.
- A release is one zip per system: `extension/`, the `xport` program and the installer.
- CI runs the tests on Windows, Mac and Linux. A version tag builds the zips with `bun build --compile` and attaches them to a GitHub Release.
