import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const html = readFileSync('out/web/index.html');
const digest = createHash('sha256').update(html).digest('hex');
const remote = `set -eu
root=/var/www/musicboxmc-web
dir=$root/app
dest=$dir/index.html
backups=/var/backups/musicboxmc-web
test -d "$root" && test ! -L "$root" || exit 1
test ! -L "$dir"
test ! -L "$dest"
if [ -e "$dir" ]; then
  test -d "$dir"
  test ! -e "$dest" || grep -Eq '<title>MusicboxMC( 网页版)?</title>' "$dest"
else
  install -d -m 755 "$dir"
fi
install -d -m 700 "$backups"
tmp=$(mktemp "$dir/.upload.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
echo "${digest}  $tmp" | sha256sum -c -
previous=
if [ -e "$dest" ]; then
  test -f "$dest"
  if cmp -s "$tmp" "$dest"; then
    echo "Already current"
    exit 0
  fi
  previous=$(mktemp "$backups/app-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
  cp -p -- "$dest" "$previous"
  echo "Backup $previous"
fi
chmod 644 "$tmp"
mv -fT -- "$tmp" "$dest"
if ! curl -fsS --max-time 12 http://127.0.0.1:13293/app/ | cmp -s - "$dest"; then
  if [ -n "$previous" ]; then
    cp -p -- "$previous" "$tmp"
    mv -fT -- "$tmp" "$dest"
  else
    rm -f -- "$dest"
  fi
  echo "Origin check failed, publication rolled back" >&2
  exit 1
fi
echo "Verified /app/ ${digest}"`;

// The SSH agent supplies credentials. Neither paths nor shell code come from a website request.
const command =
  "sudo -n flock -n /run/lock/musicboxmc-web.lock sh -c '" + remote.replaceAll("'", "'\\''") + "'";
execFileSync(
  'ssh',
  ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', 'myServer', command],
  {
    input: html,
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 60000,
  },
);
