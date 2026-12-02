#!/bin/sh
# Installs the X-Port native messaging host, its Chromium manifests and the `xport` symlink.
# Mac and Linux. Two layouts: a repo checkout (runs the host with Bun) and a release folder
# (uses the `xport` program next to this script, no Bun needed).
# Idempotent: safe to run again after the folder moves.
set -eu

src=$0
while [ -L "$src" ]; do
  dir=$(cd -P "$(dirname "$src")" && pwd)
  src=$(readlink "$src")
  case $src in /*) ;; *) src=$dir/$src ;; esac
done
root=$(cd -P "$(dirname "$src")" && pwd)

os=$(uname -s)
case $os in
  Darwin) data="$HOME/Library/Application Support/X-Port" ;;
  Linux) data="${XDG_DATA_HOME:-$HOME/.local/share}/x-port" ;;
  *)
    echo "install: unsupported system: $os" >&2
    exit 1
    ;;
esac
mkdir -p "$data"
wrapper="$data/xport-host"

host_ts="$root/host/xport.ts"
program="$root/xport"

if [ -f "$host_ts" ]; then
  # Repo checkout: run the TypeScript host with Bun.
  layout=repo
  bun=$(command -v bun || true)
  if [ -z "$bun" ]; then bun="$HOME/.bun/bin/bun"; fi
  if [ ! -x "$bun" ]; then
    echo "install: bun not found (install Bun 1.4+)" >&2
    exit 1
  fi
  bun=$(cd "$(dirname "$bun")" && pwd)/$(basename "$bun")

  cat > "$wrapper" <<EOF
#!/bin/sh
# Written by X-Port install.sh. Chrome starts hosts with a bare PATH.
exec "$bun" "$host_ts" host "\$@"
EOF
  chmod 755 "$wrapper"
  extension_dir="$root/extension"
  xport_cmd="$root/bin/xport"
  echo "installed host:    $wrapper"
elif [ -f "$program" ]; then
  # Release folder: copy the program and the extension next to the data, then run the program.
  layout=release
  rm -rf "$data/extension"
  cp -R "$root/extension" "$data/extension"
  cp "$program" "$data/xport"
  chmod 755 "$data/xport"

  cat > "$wrapper" <<EOF
#!/bin/sh
# Written by X-Port install.sh. Chrome starts hosts with a bare PATH.
exec "$data/xport" host "\$@"
EOF
  chmod 755 "$wrapper"
  if [ "$os" = Darwin ]; then
    # Downloaded files are quarantined, and Chrome will not run them.
    xattr -dr com.apple.quarantine "$data/extension" "$data/xport" 2>/dev/null || true
  fi
  extension_dir="$data/extension"
  xport_cmd="$data/xport"
  echo "installed host:    $wrapper"
  echo "installed program: $data/xport"
else
  echo "install: neither host/xport.ts nor an xport program found in $root" >&2
  exit 1
fi

# Each Chromium browser reads host manifests from its own folder, so register in every one present.
registered=0
if [ "$os" = Darwin ]; then
  base="$HOME/Library/Application Support"
  set -- "Google/Chrome" "Google/Chrome Beta" "Google/Chrome Dev" "Google/Chrome Canary" \
    "Chromium" "BraveSoftware/Brave-Browser" "Microsoft Edge" "Arc/User Data" "Vivaldi"
else
  base="${XDG_CONFIG_HOME:-$HOME/.config}"
  set -- google-chrome google-chrome-beta google-chrome-unstable chromium \
    BraveSoftware/Brave-Browser microsoft-edge vivaldi
fi

for name in "$@"; do
  [ -d "$base/$name" ] || continue
  hosts="$base/$name/NativeMessagingHosts"
  mkdir -p "$hosts"
  cat > "$hosts/dev.xport.host.json" <<EOF
{
  "name": "dev.xport.host",
  "description": "X-Port local capture host",
  "path": "$wrapper",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://mdandgpabfjddaadkaacknhdcbgpjmao/"]
}
EOF
  echo "registered host:   $hosts/dev.xport.host.json"
  registered=$((registered + 1))
done

if [ "$registered" -eq 0 ]; then
  echo "install: no Chromium browser found under $base" >&2
  exit 1
fi

mkdir -p "$HOME/.local/bin"
ln -sfn "$xport_cmd" "$HOME/.local/bin/xport"
echo "linked:            $HOME/.local/bin/xport -> $xport_cmd"

if [ "$layout" = repo ]; then
  for name in x-port x-port-tune; do
    skill="$root/.agents/skills/$name"
    skill_link="$HOME/.agents/skills/$name"
    if [ -d "$skill" ]; then
      mkdir -p "$HOME/.agents/skills"
      if [ -e "$skill_link" ] && [ ! -L "$skill_link" ]; then
        echo "skipped skill:     $skill_link exists and is not a link"
      else
        ln -sfn "$skill" "$skill_link"
        echo "linked skill:      $skill_link -> $skill"
      fi
    fi
  done
fi

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "note: add \$HOME/.local/bin to PATH to run xport" ;;
esac

echo
echo "Load this folder at chrome://extensions (Developer mode, then Load unpacked):"
echo "  $extension_dir"
echo

# Optional pool setup. Enter skips. stdin is not a terminal in scripts and CI, so stay quiet there.
if [ -t 0 ]; then
  printf 'Server URL (Enter to skip): '
  server_url=
  IFS= read -r server_url || server_url=
  server_url=$(printf '%s' "$server_url" | tr -d '\r')
  if [ -n "$server_url" ]; then
    printf 'Token (Enter to skip): '
    token=
    # The token is not echoed while it is typed, and the terminal is always put back.
    saved_stty=
    if [ -t 0 ]; then
      saved_stty=$(stty -g 2>/dev/null || true)
      stty -echo 2>/dev/null || true
    fi
    IFS= read -r token || token=
    if [ -n "$saved_stty" ]; then
      stty "$saved_stty" 2>/dev/null || true
      printf '\n'
    fi
    token=$(printf '%s' "$token" | tr -d '\r')
    if [ -n "$token" ]; then
      # On stdin, never on the command line, where any user could read it from the process list.
      if printf '%s\n' "$token" | "$xport_cmd" connect "$server_url"; then
        echo "connected:         $server_url"
      else
        echo "install: could not connect to $server_url" >&2
      fi
      token=
    else
      # Enter at the token prompt skips the pool: it never asks a second time.
      echo "skipped pool setup: no token"
    fi
  fi
fi
