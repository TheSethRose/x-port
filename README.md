# X-Port

Saves posts, trends and authors seen on X into one local SQLite file. No requests to X, no build step.

## Install

### From a release zip

Download the zip for your system and unzip it, then run the installer inside:

- Mac and Linux: `./install.sh`
- Windows: `install.cmd`

It writes the native host and its manifests for every Chromium browser it finds, then prints the `extension/` folder to load at `chrome://extensions` (Developer mode, "Load unpacked"). At the end it asks once for a pool token. The token is optional, and Enter skips it. The server is built in. A release needs no Bun.

### From a repo checkout

1. Load `extension/` in Chrome at `chrome://extensions` (Developer mode, "Load unpacked").
2. Run `./install.sh`. It writes the native host wrapper and the Chrome host manifest, links `xport` into `~/.local/bin`, and links the `x-port` skill in `~/.agents/skills/`.
3. Check it: `xport status`.

A repo checkout needs Bun 1.4 or newer.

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
| `xport connect` | Points this machine at the pool server (built in); you only type a token, at a hidden prompt or piped in |
| `xport disconnect` | Forgets the server and token, stops sync |
| `xport sync` | Pushes this machine's captures and pulls the pool now |
| `xport serve` | Runs the pool server on this machine |
| `xport admin <cmd>` | Server side: add a user and print its token once, list users, set the oldest accepted client |

Shared filters: `--since 24h\|7d`, `--limit`, `--surface`, `--author`, `--lang`, `--kind`, `--min-likes`. Add `--json` for JSON.

## Database

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/X-Port` |
| Windows | `%APPDATA%\X-Port` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/x-port` |

`xport.db` sits there (WAL), and `config.json` next to it once a pool server is set. Set `XPORT_DB` to use another path.

## Tests

`bun test host`
