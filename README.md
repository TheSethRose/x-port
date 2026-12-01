# X-Port

Saves posts, trends and authors seen on X into one local SQLite file. No requests to X, no build step.

## Install

1. Load `extension/` in Chrome at `chrome://extensions` (Developer mode, "Load unpacked").
2. Run `./install.sh` from this repo. It writes the native host wrapper, the Chrome host manifest, the `xport` symlink, and the `x-port` skill link in `~/.agents/skills/`.
3. Check it: `xport status`.

Requires Bun 1.4 or newer.

## Commands

| Command | What it gives |
|---|---|
| `xport today` | Digest: fastest posts, trends, searches, rising terms |
| `xport top` | Posts ranked by `--by speed\|likes\|views\|rate\|lift\|projected` |
| `xport search <words>` | Full-text search |
| `xport topics` | Rising words, phrases, hashtags, cashtags, link domains |
| `xport author <handle>` | That author's saved posts and numbers |
| `xport thread <id>` | A post and its saved replies |
| `xport trends` | Trend history with times seen |
| `xport sql "<query>"` | Read-only SQL |
| `xport status` | Counts, file size, last capture, failures by page type |
| `xport schema` | Tables and columns |
| `xport prune --older-than 180d` | Deletes old rows, asks first |

Shared filters: `--since 24h\|7d`, `--limit`, `--surface`, `--author`, `--lang`, `--kind`, `--min-likes`. Add `--json` for JSON.

## Database

`~/Library/Application Support/X-Port/xport.db` (WAL). Set `XPORT_DB` to use another path.

## Tests

`bun test host`
