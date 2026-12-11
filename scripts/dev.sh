#!/usr/bin/env bash
# Local development without Docker: downloads the aas2cd release jar (once), compiles the server
# and serves API and web page on http://localhost:8080. Needs a JDK 21 or newer.
#
#   scripts/dev.sh            # port 8080
#   PORT=9000 scripts/dev.sh
set -euo pipefail
cd "$(dirname "$0")/.."

AAS2CD_VERSION="${AAS2CD_VERSION:-$(sed -n 's/^ARG AAS2CD_VERSION=//p' Dockerfile)}"
AAS2CD_SHA256="$(sed -n 's/^ARG AAS2CD_SHA256=//p' Dockerfile)"
JAR="build/lib/aas2cd-${AAS2CD_VERSION}.jar"

if [[ ! -f "$JAR" ]]; then
  mkdir -p build/lib
  echo "Downloading aas2cd ${AAS2CD_VERSION} ..."
  curl -fL -o "$JAR.part" \
    "https://github.com/awortmann/aas2cd/releases/download/v${AAS2CD_VERSION}/aas2cd-${AAS2CD_VERSION}.jar"
  if [[ "$(shasum -a 256 "$JAR.part" | cut -d' ' -f1)" != "$AAS2CD_SHA256" ]]; then
    echo "Checksum mismatch for $JAR" >&2
    exit 1
  fi
  mv "$JAR.part" "$JAR"
fi

# a JDK 21+: JAVA_HOME, else java on the PATH, else Homebrew's openjdk
if [[ -n "${JAVA_HOME:-}" ]]; then
  PATH="$JAVA_HOME/bin:$PATH"
elif ! java -version >/dev/null 2>&1 && [[ -x /opt/homebrew/opt/openjdk/bin/java ]]; then
  PATH="/opt/homebrew/opt/openjdk/bin:$PATH"
fi

rm -rf build/classes
javac --release 21 -cp "$JAR" -d build/classes $(find server/src -name '*.java')
echo "http://localhost:${PORT:-8080}"
WEB_ROOT=web exec java -cp "build/classes:$JAR" de.wortmann.aas2cdweb.Server
