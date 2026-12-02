#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CROW_REPO="${AVRONE_CROW_OS_REPO_PATH:-$(cd "$ROOT/.." && pwd)/crow-os}"
CONTROL12_REPO="${AVRONE_CONTROL12_LATTICE_OPS_PATH:-$(cd "$ROOT/.." && pwd)/control12-lattice-ops}"
PYTHON="${AVRONE_CROW_OS_PYTHON:-python3}"
LOCAL_ROOT="${AVRONE_I2_LOCAL_ROOT:-$ROOT/.local/avrone-i2}"

if [[ ! -f "$CONTROL12_REPO/control-plane/avrone_i2_sandbox_policy.py" ]]; then
  echo "CONTROL12 Lattice Ops checkout not found at: $CONTROL12_REPO" >&2
  echo "Set AVRONE_CONTROL12_LATTICE_OPS_PATH to the local control12-lattice-ops checkout." >&2
  exit 2
fi
if [[ ! -f "$CROW_REPO/src/crow_os/runtime.py" ]]; then
  echo "Crow OS checkout not found at: $CROW_REPO" >&2
  echo "Set AVRONE_CROW_OS_REPO_PATH to the local crow-os checkout." >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required." >&2
  exit 2
fi
if ! command -v "$PYTHON" >/dev/null 2>&1; then
  echo "Python 3.11+ is required for the Crow OS ledger adapter." >&2
  exit 2
fi

mkdir -p "$LOCAL_ROOT/platform" "$LOCAL_ROOT/crow-os"
export AVRONE_CROW_OS_REPO_PATH="$CROW_REPO"
export AVRONE_CONTROL12_LATTICE_OPS_PATH="$CONTROL12_REPO"
export AVRONE_CROW_OS_HOME="${AVRONE_CROW_OS_HOME:-$LOCAL_ROOT/crow-os}"
export AVRONE_CROW_OS_PYTHON="$PYTHON"
export AVRONE_RESEARCH_PROVIDER="${AVRONE_RESEARCH_PROVIDER:-fixture}"
export CONTROL12_PLATFORM_ROOT="${CONTROL12_PLATFORM_ROOT:-$LOCAL_ROOT/platform}"
export CONTROL12_PLATFORM_HOST="${CONTROL12_PLATFORM_HOST:-127.0.0.1}"
export CONTROL12_PLATFORM_PORT="${CONTROL12_PLATFORM_PORT:-4400}"
export CONTROL12_PLATFORM_TOKEN="${CONTROL12_PLATFORM_TOKEN:-}"
export AVRONE_RESEARCH_EVIDENCE_DIR="${AVRONE_RESEARCH_EVIDENCE_DIR:-$LOCAL_ROOT/evidence}"

# This creates the normal Crow OS development-mode key only. Production
# mode requires separately provisioned operator signing material.
PYTHONPATH="$CROW_REPO/src${PYTHONPATH:+:$PYTHONPATH}" "$PYTHON" - <<'PY'
import os
from pathlib import Path
from crow_os.runtime import Kernel

home = Path(os.environ["AVRONE_CROW_OS_HOME"])
kernel = Kernel(home, production=False)
result = kernel.ledger.verify()
if not result.get("ok"):
    raise SystemExit(f"Crow OS ledger verification failed: {result}")
print(f"Crow OS dev ledger ready: {home}")
PY

echo "AVRONE-I2 local profile: provider=$AVRONE_RESEARCH_PROVIDER"
echo "API: http://$CONTROL12_PLATFORM_HOST:$CONTROL12_PLATFORM_PORT"
echo "No cloud credentials are required in fixture mode."
cd "$ROOT"
exec npm --prefix platform start
