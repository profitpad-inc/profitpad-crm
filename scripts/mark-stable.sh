#!/usr/bin/env bash
# Marks a release as the stable one: what weekly maintenance installs on every
# CRM that has it on, and what new installs start with.
#
#   ./scripts/mark-stable.sh 0.4.1     mark it (or an older one, to stop a bad one)
#   ./scripts/mark-stable.sh none      no stable release: maintenance installs none
#
# Only changes deploy/install/stable.txt. It takes effect once that is pushed to
# main (GitHub may take about 5 minutes to serve it). A CRM never goes back to an
# older release, so moving the marker back only stops others from getting it.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=profitpad-inc/profitpad-crm
die() { echo "mark-stable: $*" >&2; exit 1; }
v="${1:-}"; v="${v#v}"
file=deploy/install/stable.txt
now="$(head -n 1 "$file" | tr -d '[:space:]')"
[[ $# -eq 1 ]] || die "which release? (now: $now)"
if [[ "$v" != none ]]; then
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "$v is not a release such as 0.4.1"
  assets="$(gh release view "v$v" --repo "$repo" --json isDraft,isPrerelease,assets -q 'select(.isDraft or .isPrerelease | not) | .assets[].name')" \
    || die "there is no release v$v"
  for f in docker-compose.yml install.sh; do grep -qx "$f" <<<"$assets" || die "v$v has no $f (or is a draft)"; done
  # older installers do not know how to install one release and stay on it
  curl -fsSL "https://github.com/$repo/releases/download/v$v/install.sh" | grep -c PCRM_INSTALL_RELEASE >/dev/null \
    || die "v$v is from before stable releases; mark a newer one"
fi
echo "$v" > "$file"
echo "stable: $now -> $v. Commit and push $file to main for it to take effect."
