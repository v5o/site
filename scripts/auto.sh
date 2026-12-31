#!/usr/bin/env bash
# Downloads new YouTube links on your own Linux computer, for when YouTube
# refuses GitHub's. Every 10 minutes, while the computer is on, it looks for new
# links in videos/youtube.txt, downloads them and publishes them on GitHub.
#
#   bash scripts/auto.sh install    set it up (asks for one step on GitHub)
#   bash scripts/auto.sh run        look for new links right now
#   bash scripts/auto.sh log        show what it did
#   bash scripts/auto.sh remove     take it off this computer again
#
# It works in a folder of its own and with a key that only opens this one
# repository. Nothing else on the computer is touched.
set -euo pipefail

REPO="${SITE_REPO:-v5o/site}"
HOME_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/site-videos"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
KEY="$HOME_DIR/key" COPY="$HOME_DIR/site" REMOTE="${SITE_REMOTE:-git@github.com:$REPO.git}"
export GIT_SSH_COMMAND="ssh -i '$KEY' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile='$HOME_DIR/known_hosts'"

# Uses the Node that is installed, or else gets its own.
need_node() {
  if [ -x "$HOME_DIR/node/bin/node" ]; then PATH="$HOME_DIR/node/bin:$PATH"; fi
  if command -v node >/dev/null && command -v npm >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; then return; fi
  local arch base file; case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "Install Node first: https://nodejs.org"; exit 1 ;; esac
  echo "Getting Node"
  base=https://nodejs.org/dist/latest-v26.x; rm -rf "$HOME_DIR/node.new"; mkdir -p "$HOME_DIR/node.new"; cd "$HOME_DIR/node.new"
  curl -fsS -O "$base/SHASUMS256.txt"; file=$(grep -o "node-v.*-linux-$arch\.tar\.gz" SHASUMS256.txt); curl -fsS -O "$base/$file"
  grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet; tar -xzf "$file" --strip-components=1; rm "$file"
  mv "$HOME_DIR/node.new" "$HOME_DIR/node"; PATH="$HOME_DIR/node/bin:$PATH"; cd "$HOME_DIR"
}

run() {
  exec 9>"$HOME_DIR/lock"; flock -n 9 || { echo "Already busy"; return; }
  need_node; cd "$COPY"
  git fetch -q --depth 1 origin main; git reset -q --hard origin/main; git clean -fdq videos
  node scripts/videos.mjs --waiting || return 0
  npm install --no-audit --no-fund --no-package-lock --silent
  node scripts/videos.mjs || true # what did work is still published
  git add -A videos
  if git diff --cached --quiet; then return; fi
  git -c user.name="site videos" -c user.email="videos@localhost" commit -qm "Update videos"
  # If main changed meanwhile, the next round starts again from there.
  if git push -q origin HEAD:main; then echo "Published"; else echo "Could not publish, trying again next time"; fi
}

install() {
  mkdir -p "$HOME_DIR"; chmod 700 "$HOME_DIR"
  [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "site videos on $(uname -n)" -f "$KEY"
  if ! [ -d "$COPY/.git" ] || ! git -C "$COPY" push -q --dry-run origin HEAD:refs/heads/key-check 2>/dev/null; then
    echo; echo "1. Open   https://github.com/$REPO/settings/keys/new"
    echo "2. Title  anything"; echo "3. Key    $(cat "$KEY.pub")"
    echo "4. Tick   Allow write access"; echo "5. Click  Add key"; echo; echo "Waiting for that..."
    until git ls-remote -q "$REMOTE" HEAD >/dev/null 2>&1; do sleep 5; done
  fi
  [ -d "$COPY/.git" ] || { echo "Getting the videos, this takes a while the first time"; git clone -q --depth 1 --branch main "$REMOTE" "$COPY"; }
  git -C "$COPY" push -q --dry-run origin HEAD:refs/heads/key-check || { echo "The key can't write. Delete it on GitHub, and add it again with \"Allow write access\" ticked."; exit 1; }
  # Started from a copy of its own, so an update can't change it halfway.
  cp "$COPY/scripts/auto.sh" "$HOME_DIR/auto.sh"
  mkdir -p "$UNITS"
  printf '[Unit]\nDescription=Download new YouTube links for the site\n\n[Service]\nType=oneshot\nNice=15\nExecStart=/usr/bin/env bash "%s" run\n' "$HOME_DIR/auto.sh" > "$UNITS/site-videos.service"
  printf '[Unit]\nDescription=Look for new YouTube links for the site\n\n[Timer]\nOnStartupSec=2min\nOnUnitInactiveSec=10min\n\n[Install]\nWantedBy=timers.target\n' > "$UNITS/site-videos.timer"
  systemctl --user daemon-reload; systemctl --user enable --now site-videos.timer; systemctl --user start --no-block site-videos.service
  echo "Done. New links are downloaded by themselves while this computer is on."
}

remove() {
  systemctl --user disable --now site-videos.timer 2>/dev/null || true
  rm -f "$UNITS/site-videos.service" "$UNITS/site-videos.timer"; systemctl --user daemon-reload
  rm -rf "$HOME_DIR"
  echo "Removed. Also delete the key on https://github.com/$REPO/settings/keys"
}

case "${1:-}" in
  install) install ;; run) run ;; remove) remove ;;
  log) journalctl --user -u site-videos.service -n 60 --no-pager ;;
  *) sed -n '2,/^set/{/^#/s/^# \{0,1\}//p}' "$0" ;;
esac
