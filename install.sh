#!/bin/sh
# Installs the X-Port native messaging host, its Chrome manifest, the `xport` symlink, and the skill links.
# Idempotent: safe to run again after the repo moves.
set -eu

src=$0
while [ -L "$src" ]; do
  dir=$(cd -P "$(dirname "$src")" && pwd)
  src=$(readlink "$src")
  case $src in /*) ;; *) src=$dir/$src ;; esac
done
root=$(cd -P "$(dirname "$src")" && pwd)
host_ts="$root/host/xport.ts"

if [ ! -f "$host_ts" ]; then
  echo "install: $host_ts not found" >&2
  exit 1
fi

bun=$(command -v bun || true)
if [ -z "$bun" ]; then bun="$HOME/.bun/bin/bun"; fi
if [ ! -x "$bun" ]; then
  echo "install: bun not found (install Bun 1.4+)" >&2
  exit 1
fi
bun=$(cd "$(dirname "$bun")" && pwd)/$(basename "$bun")

support="$HOME/Library/Application Support/X-Port"
mkdir -p "$support"
wrapper="$support/xport-host"
cat > "$wrapper" <<EOF
#!/bin/sh
# Written by X-Port install.sh. Chrome starts hosts with a bare PATH.
exec "$bun" "$host_ts" host "\$@"
EOF
chmod 755 "$wrapper"

# Each Chromium browser reads host manifests from its own folder, so register in every one present.
app_support="$HOME/Library/Application Support"
registered=0
for data in \
  "Google/Chrome" "Google/Chrome Beta" "Google/Chrome Dev" "Google/Chrome Canary" \
  "Chromium" "BraveSoftware/Brave-Browser" "Microsoft Edge" "Arc/User Data" "Vivaldi"
do
  [ -d "$app_support/$data" ] || continue
  hosts="$app_support/$data/NativeMessagingHosts"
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
  echo "install: no Chromium browser found under $app_support" >&2
  exit 1
fi

mkdir -p "$HOME/.local/bin"
ln -sfn "$root/bin/xport" "$HOME/.local/bin/xport"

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

echo "installed host:    $wrapper"
echo "linked:            $HOME/.local/bin/xport -> $root/bin/xport"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "note: add \$HOME/.local/bin to PATH to run xport" ;;
esac
