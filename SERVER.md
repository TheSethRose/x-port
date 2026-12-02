# Running the pool server

This page is for the person who hosts the pool. Contributors only need the README.

These commands work only on the machine that runs the server. They open the pool's database file directly. The pool has no admin access over the network.

## Start the server

`xport serve` runs the pool on this machine. It listens on a local socket and opens no network port. A tunnel carries outside traffic to that socket.

| Flag | What it does |
|---|---|
| `--socket <path>` | Uses another socket file |
| `--port <n>` | Listens on a local port instead of a socket |
| `--db <path>` | Uses another database file |

The database is `server.db` in the X-Port data folder.

## Add a contributor

1. `xport admin add-user "Name"` prints a token once. Send it to that person privately.
2. `xport admin users` lists everyone and when they last sent data.
3. `xport admin ban <id>` turns a token off. `xport admin unban <id>` turns it back on.

## Require a newer client

`xport admin min-version <v>` sets the oldest client version the pool accepts. Older clients are told to update.
