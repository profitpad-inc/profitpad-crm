#!/usr/bin/env bash
# Updates an install on ProfitPad's own server.
#
#   ./scripts/deploy.sh          the live CRM, crm.profitpad.com
#                                (/opt/profitpad-crm, :main): after a push
#                                to main
#   ./scripts/deploy.sh defense  the defense CRM, crm.defense.profitpad.com
#                                (/opt/profitpad-defense-crm, :latest): after
#                                tagging a release
#   ./scripts/deploy.sh health   the health CRM, crm.health.profitpad.com
#                                (/opt/profitpad-health-crm, Strict mode on):
#                                after tagging a release
#   ./scripts/deploy.sh sandbox  the public sandbox CRM, sandbox.profitpad.com
#                                (/opt/profitpad-sandbox-crm, wiped weekly):
#                                after tagging a release; also copies its
#                                reset script, timer and sample data script
#                                from that release's commit
#   ./scripts/deploy.sh sandbox --setup
#                                the sandbox's first install instead
#                                (deploy/sandbox/setup.sh)
#   ./scripts/deploy.sh sandbox --main
#                                origin/main instead of the newest release (the
#                                next one without it goes back to releases)
#   ./scripts/deploy.sh sandbox --keys
#                                also copies the keys from the live CRM again
#                                (setup.sh keys); goes with --main
#   ./scripts/deploy.sh <any of them> --postgres 18
#                                the same, and then moves its database to this
#                                Postgres version (install.sh, PCRM_POSTGRES):
#                                offline while the data is copied. Also puts
#                                install.sh of that commit on the server first
#
# 1. picks the commit: origin/main (checking your main has nothing unpushed),
#    or the newest release's tag for defense, health and the sandbox
# 2. waits for the GitHub Actions runs on it (CI and Images; Images on the
#    tag for defense) to finish, and stops if any of them failed
# 3. runs install.sh in that install's folder on the server (pulls the new
#    images, migrates, restarts)
# 4. checks that every container of that install runs that commit
#
# DEPLOY_DRY_RUN=1 stops after step 2. DEPLOY_TIMEOUT_MIN (default 30) caps
# the wait. Needs gh (signed in) and PCRM_DEPLOY_HOST, the server's SSH host
# (set in the environment or in the gitignored .local.env at the repo root).
set -euo pipefail

repo=profitpad-inc/profitpad-crm
root="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${PCRM_DEPLOY_HOST:-}" && -f "$root/.local.env" ]]; then set -a; . "$root/.local.env"; set +a; fi
host=${PCRM_DEPLOY_HOST:?set PCRM_DEPLOY_HOST to the SSH host of the server, or put it in .local.env}
timeout_min=${DEPLOY_TIMEOUT_MIN:-30}

say() { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { printf 'deploy: %s\n' "$*" >&2; exit 1; }

target=${1:-live}
case "$target" in
  live) dir=/opt/profitpad-crm; prefix=pc ;;
  defense) dir=/opt/profitpad-defense-crm; prefix=pc-defense ;;
  health) dir=/opt/profitpad-health-crm; prefix=pc-health ;;
  sandbox) dir=/opt/profitpad-sandbox-crm; prefix=pc-sandbox ;;
  *) die "usage: deploy.sh [live|defense|health|sandbox [--setup | --main --keys]] [--postgres 18]" ;;
esac
setup=""; main=""; keys=""; postgres=""
[[ "$target" != live ]] || main=1
[[ $# -eq 0 ]] || shift
while [[ $# -gt 0 ]]; do
  flag=$1; shift
  if [[ "$flag" == --postgres ]]; then
    [[ "${1:-}" == 18 ]] || die "--postgres takes 18"
    postgres=$1; shift
    continue
  fi
  [[ "$target" == sandbox ]] || die "$flag is only for the sandbox"
  case "$flag" in
    --setup) setup=1 ;;
    --main) main=1 ;;
    --keys) keys=1 ;;
    *) die "unknown option: $flag" ;;
  esac
done
[[ -z "$setup" || -z "$main$keys$postgres" ]] || die "--setup goes alone"

cd "$(dirname "$0")/.."
if [[ -n "$main" ]]; then
  git fetch -q origin main
  sha=$(git rev-parse origin/main)
  if [[ "$(git rev-parse HEAD)" != "$sha" ]]; then
    ahead=$(git rev-list --count origin/main..HEAD)
    [[ "$ahead" -eq 0 ]] || die "you have $ahead commit(s) not on GitHub yet; push first"
    say "note: your checkout is behind origin/main; deploying origin/main (${sha:0:7})"
  fi
  # every run on the commit (main and, when tagged there, the tag)
  run_select='.headSha == "'"$sha"'"'
  label="main"
else
  tag=$(gh release view --repo "$repo" --json tagName -q .tagName) || die "no release found"
  git fetch -q origin tag "$tag" --no-tags
  sha=$(git rev-list -n 1 "$tag")
  run_select='.headSha == "'"$sha"'" and .headBranch == "'"$tag"'"'
  label="release $tag"
fi
short=${sha:0:7}
say "deploying $label ($short) to $target: $(git log -1 --format=%s "$sha")"

# Runs can take a few seconds to show up after a push, so wait for both.
# The newest runs are read unfiltered and matched here: GitHub's own --commit
# and --branch filters can return nothing for a while after a push (v0.3.12
# waited on them forever although every run had passed).
deadline=$(( $(date +%s) + timeout_min * 60 ))
while :; do
  runs=$(gh run list --repo "$repo" --limit 40 --json databaseId,workflowName,status,conclusion,headSha,headBranch \
    -q ".[] | select($run_select) | \"\\(.workflowName)\\t\\(.status)\\t\\(.conclusion)\\t\\(.databaseId)\"")
  have_images=$(grep -c '^Images	' <<<"$runs" || true)
  failed=$(awk -F'\t' '$2=="completed" && $3!="success" && $3!="skipped" {print $1" ("$3")"}' <<<"$runs")
  [[ -z "$failed" ]] || die "failed on GitHub: $failed  (gh run list --repo $repo --commit $sha)"
  pending=$(awk -F'\t' '$2!="completed" {print $1}' <<<"$runs" | sort -u | paste -sd, -)
  if [[ "$have_images" -gt 0 && -z "$pending" ]]; then
    say "GitHub: all runs passed"
    break
  fi
  (( $(date +%s) < deadline )) || die "still waiting after $timeout_min minutes (${pending:-no Images run yet}); check the Actions tab"
  status_line="waiting for ${pending:-the Images run to start}"
  [[ "$status_line" == "${last:-}" ]] || say "$status_line"
  last=$status_line
  sleep 15
done

[[ -z "${DEPLOY_DRY_RUN:-}" ]] || { say "dry run: not touching the server"; exit 0; }
if [[ "$target" == sandbox ]]; then
  # the sandbox's own files, from the commit being deployed, into a folder
  # on the server next to deploy/sandbox/setup.sh
  say "copying the sandbox files of $short to the server"
  # a new folder only this SSH user can write to: root runs what is in it
  stage=$(ssh -o ClearAllForwardings=yes "$host" 'mktemp -d /tmp/pcrm-sandbox.XXXXXXXXXX' </dev/null)
  [[ "$stage" =~ ^/tmp/pcrm-sandbox\.[A-Za-z0-9]{10}$ ]] || die "could not make a folder on the server for the sandbox files"
  trap 'ssh -o ClearAllForwardings=yes "$host" "rm -rf $stage" </dev/null || true' EXIT
  git archive --format=tar "$sha" deploy/sandbox scripts/generate_sample_data.py scripts/landing-pages scripts/sample-views \
    | ssh -o ClearAllForwardings=yes "$host" "set -e; tar -x -C $stage
      cd $stage && cp scripts/generate_sample_data.py deploy/sandbox/ && cp -r scripts/landing-pages scripts/sample-views deploy/sandbox/"
  if [[ -n "$setup" ]]; then
    say "setting up the sandbox (deploy/sandbox/setup.sh)"
    ssh -o ClearAllForwardings=yes "$host" "sudo bash $stage/deploy/sandbox/setup.sh" </dev/null
  else
    ssh -o ClearAllForwardings=yes "$host" "set -e; s=$stage/deploy/sandbox
      sudo test -f $dir/.env || { echo 'no sandbox install yet: ./scripts/deploy.sh sandbox --setup' >&2; exit 1; }
      sudo install -m 700 \$s/reset.sh $dir/reset.sh
      sudo install -m 644 \$s/generate_sample_data.py $dir/generate_sample_data.py
      sudo rm -rf $dir/landing-pages $dir/sample-views && sudo cp -r \$s/landing-pages \$s/sample-views $dir/
      sudo install -m 644 \$s/profitpad-sandbox-reset.service \$s/profitpad-sandbox-reset.timer /etc/systemd/system/
      sudo systemctl daemon-reload" </dev/null
    if [[ -n "$keys" ]]; then
      ssh -o ClearAllForwardings=yes "$host" "sudo bash $stage/deploy/sandbox/setup.sh keys" </dev/null
    fi
  fi
  ssh -o ClearAllForwardings=yes "$host" "rm -rf $stage" </dev/null
  trap - EXIT
fi
if [[ -z "$setup" ]]; then
  say "updating $target on the server"
  # the sandbox follows releases (latest) or, with --main, main
  version=""
  [[ "$target" != sandbox ]] || version="PCRM_VERSION=$([[ -n "$main" ]] && echo main || echo latest)"
  if [[ -n "$postgres" ]]; then
    git show "$sha:deploy/install/install.sh" | grep 'move_postgres' >/dev/null || die "$label cannot move the database yet"
    git show "$sha:deploy/install/install.sh" | ssh -o ClearAllForwardings=yes "$host" "cd $dir && sudo tee .install.sh.new >/dev/null && sudo bash -n .install.sh.new && sudo mv -f .install.sh.new install.sh"
    version+=" PCRM_POSTGRES=$postgres"
  fi
  # -o ServerAliveInterval: copying a large database says nothing for a while
  ssh -o ClearAllForwardings=yes -o ServerAliveInterval=30 "$host" "cd $dir && sudo $version bash install.sh" </dev/null
fi

say "checking the containers"
bad=0
for s in api web migrate renderer; do
  rev=$(ssh -o ClearAllForwardings=yes "$host" \
    "sudo docker inspect --format '{{index .Config.Labels \"org.opencontainers.image.revision\"}}' $prefix-$s" </dev/null)
  if [[ "$rev" == "$sha" ]]; then
    say "  $s $short"
  else
    say "  $s ${rev:0:7} (expected $short)"
    bad=1
  fi
done
[[ $bad -eq 0 ]] || die "some containers are not on $short"
say "done: $target runs $short"
