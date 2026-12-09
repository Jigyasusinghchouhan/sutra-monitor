#!/usr/bin/env bash
# One-time repository setup for maintainers: protect `main` and (optionally) make the repo public.
# Needs the GitHub CLI logged in as the repo owner:  gh auth login
#   bash scripts/protect-repo.sh            # protect main only
#   bash scripts/protect-repo.sh --public   # also make the repository public
set -euo pipefail
REPO="${REPO:-Jigyasusinghchouhan/sutra-monitor}"
cd "$(dirname "$0")/.."

gh auth status >/dev/null || { echo "Run 'gh auth login' first." >&2; exit 1; }

# Replace any existing ruleset with the same name, then create it from the checked-in definition.
for id in $(gh api "repos/$REPO/rulesets" --jq '.[] | select(.name=="Protect main") | .id'); do
  gh api -X DELETE "repos/$REPO/rulesets/$id"
done
gh api -X POST "repos/$REPO/rulesets" --input .github/rulesets/protect-main.json >/dev/null
echo "Ruleset 'Protect main' active: PR + code-owner approval + CI required, no force-push or deletion."

# Repository settings: squash/rebase only, delete merged branches, security features on.
gh api -X PATCH "repos/$REPO" -F allow_merge_commit=false -F allow_squash_merge=true -F allow_rebase_merge=true \
  -F delete_branch_on_merge=true -F has_wiki=false >/dev/null
gh api -X PATCH "repos/$REPO" --input - >/dev/null <<'JSON'
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON
gh api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null || true
gh api -X PUT "repos/$REPO/automated-security-fixes" >/dev/null || true
gh api -X PUT "repos/$REPO/private-vulnerability-reporting" >/dev/null || true
gh repo edit "$REPO" --description "Open-source infrastructure, service and website monitoring. Agents for Linux, Windows, macOS and Docker." \
  --add-topic monitoring --add-topic observability --add-topic nextjs --add-topic self-hosted --add-topic docker --add-topic open-source >/dev/null || true

if [[ "${1:-}" == "--public" ]]; then
  gh repo edit "$REPO" --visibility public --accept-visibility-change-consequences
  echo "Repository is now PUBLIC."
fi
