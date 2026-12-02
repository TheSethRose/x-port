# X-Port

Saves posts, trends and authors seen on X into one local SQLite file. No requests to X, no build step.

## Install

You need a Chromium browser (Chrome, Edge, Brave, Arc or Vivaldi). To share with the pool you also need a token from Seth. Without a token X-Port still works, on your machine only.

1. Download the zip for your system from the [latest release](https://github.com/TheSethRose/x-port/releases/latest).

   | System | File |
   |---|---|
   | Mac, Apple chip (M1 or newer) | `xport-mac-arm64.zip` |
   | Mac, Intel chip | `xport-mac-x64.zip` |
   | Windows | `xport-windows-x64.zip` |
   | Linux | `xport-linux-x64.zip` |

2. Unzip it and run the installer.
   - Mac and Linux: open Terminal, `cd` into the unzipped folder, and run `sh ./install.sh`.
   - Windows: double-click `install.cmd`. If Windows shows "Windows protected your PC", click "More info", then "Run anyway".
3. Paste your token when it asks. Nothing shows while you paste. Press Enter with no token to stay local.
4. Load the extension. Open `chrome://extensions`, turn on "Developer mode", click "Load unpacked", and pick the folder the installer printed.
5. Check it. Open x.com and scroll for a minute. Then open a new terminal and run `xport status`. The post count should be above zero, and a `sync` line shows once you are connected.

To update, download the new zip, run the installer again, and click the reload arrow on the X-Port card at `chrome://extensions`.

To join the pool later run `xport connect`. To leave it run `xport disconnect`. Your own captures stay on your machine either way.

### What the pool gets

- Sent: public posts you saw, their numbers, trends and public author numbers.
- Never sent: posts from locked accounts, posts that quote a locked account, community posts, and what you bookmarked or liked.
- Other people never see who saw a post. They see a search term only after three people have run it in the same week.
- Seth can see which token sent which rows, and can turn a token off.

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

## Adding a contributor

On the machine that runs the pool server:

1. `xport admin add-user "Name"` prints a token once. Send it to that person privately.
2. `xport admin users` lists everyone and when they last sent data.
3. `xport admin ban <id>` turns a token off. `xport admin unban <id>` turns it back on.

## Database

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/X-Port` |
| Windows | `%APPDATA%\X-Port` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/x-port` |

`xport.db` sits there (WAL), and `config.json` next to it once a pool server is set. Set `XPORT_DB` to use another path.

## Tests

`bun test host`
