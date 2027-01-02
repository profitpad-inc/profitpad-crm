#!/usr/bin/env bash
# For .github/workflows/signal-cli.yml: whether a newer signal-cli than the one
# in deploy/install/signal.txt is out, and whether it still answers
# the way the CRM needs (api/src/sms/signal.ts).
#   signal-cli.sh newest       prints "<pinned> <newest>"
#   signal-cli.sh try <url> <version>   asks a running one
#   signal-cli.sh pin <version>         writes it in signal.txt, which every CRM follows, and the compose file
set -euo pipefail
cd "$(dirname "$0")/../.."
compose=deploy/install/docker-compose.yml
wanted=deploy/install/signal.txt
pinned="$(head -n 1 "$wanted" | tr -d '[:space:]')"

case "${1:-}" in
  newest)
    # three days old at least: a release that breaks is often replaced within days
    newest="$(gh api 'repos/AsamK/signal-cli/releases?per_page=30' --jq '[.[] | select((.draft or .prerelease | not) and (now - (.published_at | fromdate) > 259200)) | .tag_name | ltrimstr("v") | select(test("^[0-9]+(\\.[0-9]+)+$"))] | .[]' | cat - <(echo "$pinned") | sort -V | tail -n 1)"
    echo "$pinned $newest"
    ;;
  try)
    url="$2"
    ask() { curl -sf -m 20 "$url/api/v1/rpc" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":${2:-{\}}}"; }
    for _ in $(seq 1 30); do curl -sf -m 2 -o /dev/null "$url/api/v1/check" && break; sleep 2; done
    [[ "$(ask version | jq -r .result.version)" == "$3" ]] || { echo "it does not say that it is version $3"; exit 1; }
    [[ "$(ask listAccounts | jq -c .result)" == "[]" ]] || { echo "listAccounts does not answer with an empty list"; exit 1; }
    # a code to link a phone comes from Signal's servers; a few tries, for the network
    linked=""
    for _ in 1 2 3; do
      ask startLink | jq -e '.result.deviceLinkUri | startswith("sgnl://")' >/dev/null 2>&1 && { linked=1; break; }
      sleep 5
    done
    [[ -n "$linked" ]] || { echo "Signal gave no code to link a phone"; exit 1; }
    # what it knows must still be there; without an account it says so, not "method not found"
    for m in send getAttachment finishLink register verify updateProfile deleteLocalAccountData; do
      code="$(curl -s -m 20 "$url/api/v1/rpc" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$m\",\"params\":{}}" | jq -r '.error.code // 0')"
      [[ "$code" != "-32601" ]] || { echo "$m is gone"; exit 1; }
    done
    echo "signal-cli $3 answers as the CRM needs"
    ;;
  pin)
    [[ "$2" =~ ^[0-9]+(\.[0-9]+)+$ ]] || { echo "not a version: $2"; exit 1; }
    sed -i -E "s/(PCRM_SIGNAL_CURRENT:-)[0-9.]+/\1$2/" "$compose"
    echo "$2" > "$wanted"
    ;;
  *) echo "newest, try or pin"; exit 1 ;;
esac
