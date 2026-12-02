# X-Port

X-Port is a browser extension and a small program that record what you see on X. As you scroll x.com, it saves each post with its reply, repost, like, bookmark and view counts. It also saves the trends and the follower numbers on profiles you open. Everything goes into a database on your own computer.

The `xport` command reads that database. It shows which posts are growing fastest, which topics are rising and what an author has posted.

With a token, your machine also shares what it saw with a group pool. In return it gets what the others saw in the last 30 days. More people means more posts and better numbers. Without a token nothing leaves your computer.

X-Port only reads what the page already shows you. It sends nothing to X, does not scroll or click for you and changes nothing on the page. It runs on x.com only and never reads DMs.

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
   - Mac and Linux: open Terminal, `cd` into the unzipped folder and run `sh ./install.sh`.
   - Windows: double-click `install.cmd`. If Windows shows "Windows protected your PC", click "More info", then "Run anyway".
3. Paste your token when it asks. Nothing shows while you paste. Press Enter with no token to stay local.
4. Load the extension. Open `chrome://extensions`, turn on "Developer mode", click "Load unpacked" and pick the folder the installer printed.
5. Check it. Open x.com and scroll for a minute. Then open a new terminal and run `xport status`. The post count should be above zero. A `sync` line shows once you are connected.

### Update

When a new release is out, the panel shows "Update to v…" in its bottom bar. Click it, or run `xport update` in a terminal. X-Port downloads the release, checks its signature, replaces the program and the extension, and the extension reloads itself. Then refresh any open X tabs. The panel shows "Not saving" on a tab that still needs it.

Once a day X-Port asks GitHub which release is the latest. That request sends no data about you or your machine. Run `xport update --off` to stop it and `xport update --on` to bring it back.

On Windows, if the update says it could not replace the files, close the browser and run `xport update`.

To join the pool later run `xport connect`. To leave it run `xport disconnect`. Your own captures stay on your machine either way.

### What the pool gets

- Your machine sends the public posts you saw, their counts, the trends and public profile numbers.
- It never sends posts from locked accounts, posts that quote a locked account, community posts, or what you bookmarked or liked.
- Other people never see who saw a post. They see a search term only after three people have run it in the same week.
- Seth can see which token sent which rows and can turn a token off.

### From a repo checkout (for development)

1. Load `extension/` in Chrome at `chrome://extensions` (Developer mode, "Load unpacked").
2. Run `./install.sh`. It writes the native host wrapper and the Chrome host manifest, links `xport` into `~/.local/bin` and links the `x-port` skill in `~/.agents/skills/`.
3. Run `xport status` to check it.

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
| `xport connect` | Joins the pool. Asks for your token at a hidden prompt |
| `xport disconnect` | Leaves the pool and forgets the token |
| `xport sync` | Pushes this machine's captures and pulls the pool now |
| `xport update` | Installs the latest release, asks first. `--check` only looks |

Shared filters: `--since 24h\|7d`, `--limit`, `--surface`, `--author`, `--lang`, `--kind`, `--min-likes`. Add `--json` for JSON.

## Database

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/X-Port` |
| Windows | `%APPDATA%\X-Port` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/x-port` |

`xport.db` is in that folder. `config.json` appears next to it once you join the pool. Set `XPORT_DB` to use another path.

## Tests

`bun test host` and `bun test extension`
