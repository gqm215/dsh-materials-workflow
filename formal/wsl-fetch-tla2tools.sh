#!/usr/bin/env bash
# Fetch and verify the pinned tla2tools jar inside WSL/Linux.
# Invoked by scripts/formal.mjs (never executed directly by npm).
#
# Trust anchor: the SHA-256 pin, not the URL.
#   1) primary: GitHub v1.8.0 release asset (direct link)
#   2) fallback: https://nightly.tlapl.us/dist/tla2tools.jar, accepted ONLY if
#      its SHA-256 equals the pin (both were the same build on 2026-12-30,
#      docs/research/dsh-host-notes.md section 5.2).
# Cache: ${TLA_CACHE_DIR:-$HOME/.cache/tla2tools}/tla2tools-v1.8.0.jar
# Override jar location with TLA2TOOLS_JAR (still SHA-verified).
set -u

SHA="660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8"
CACHE_DIR="${TLA_CACHE_DIR:-$HOME/.cache/tla2tools}"
JAR="${TLA2TOOLS_JAR:-$CACHE_DIR/tla2tools-v1.8.0.jar}"
PRIMARY="${TLA2TOOLS_URL:-https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar}"
MIRROR="${TLA2TOOLS_MIRROR_URL:-https://nightly.tlapl.us/dist/tla2tools.jar}"

mkdir -p "$CACHE_DIR" || exit 1

verify() {
  [ -f "$1" ] && echo "$SHA  $1" | sha256sum -c - >/dev/null 2>&1
}

if verify "$JAR"; then
  echo "JAR_OK $JAR"
  exit 0
fi

echo "JAR_MISSING $JAR" >&2

try_url() {
  url="$1"
  label="$2"
  for attempt in 1 2 3; do
    echo "download $label attempt $attempt: $url" >&2
    if curl -fL --retry 2 --retry-delay 3 --connect-timeout 20 --max-time 300 \
         -C - -o "$JAR.part" "$url"; then
      if verify "$JAR.part"; then
        mv "$JAR.part" "$JAR"
        echo "JAR_OK $JAR"
        return 0
      fi
      echo "SHA-256 mismatch from $label; refusing artifact" >&2
      rm -f "$JAR.part"
    fi
    sleep 2
  done
  return 1
}

try_url "$PRIMARY" "github-release" && exit 0
if [ "$MIRROR" != "$PRIMARY" ]; then
  try_url "$MIRROR" "nightly-mirror" && exit 0
fi

echo "JAR_FETCH_FAILED: could not download a SHA-256-matching tla2tools v1.8.0 jar" >&2
exit 1
*** Delete File: D:\AI_Lab\dsh\plugins\dsh-materials-workflow\formal\wsl-fetch-mirror.sh
*** Add File: D:\AI_Lab\dsh\plugins\dsh-materials-workflow\formal\out\.gitignore
+# Generated TLC output (logs + summary.json) is never committed.
+*
+!.gitignore
*** End Patch