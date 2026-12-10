#!/usr/bin/env bash
# One-time repository setup for maintainers: protect `main`, optionally make the repo public, enable security features.
# Needs the GitHub CLI logged in as the repo owner:  gh auth login
#   bash scripts/protect-repo.sh            # protect main + security settings
#   bash scripts/protect-repo.sh --public   # also make the repository public (do this first so free-tier security features unlock)
set -uo pipefail
REPO="${REPO:-Jigyasusinghchouhan/sutra-monitor}"
cd "$(dirname "$0")/.."
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first." >&2; exit 1; }
step() { echo "-> $1"; shift; "$@" >/dev/null 2>&1 && echo "   ok" || echo "   skipped/failed (check plan or permissions)"; }

if [[ "${1:-}" == "--public" ]]; then
  step "Make repository public" gh repo edit "$REPO" --visibility public --accept-visibility-change-consequences
fi

for id in $(gh api "repos/$REPO/rulesets" --jq '.[] | select(.name=="Protect main") | .id'); do gh api -X DELETE "repos/$REPO/rulesets/$id" >/dev/null; done
step "Ruleset 'Protect main' (PR + code-owner approval + CI, no force-push/deletion)" gh api -X POST "repos/$REPO/rulesets" --input .github/rulesets/protect-main.json
step "Merge settings (squash/rebase only, delete merged branches)" gh api -X PATCH "repos/$REPO" -F allow_merge_commit=false -F allow_squash_merge=true -F allow_rebase_merge=true -F delete_branch_on_merge=true -F has_wiki=false -F has_discussions=true
step "Secret scanning + push protection" gh api -X PATCH "repos/$REPO" --input <(echo '{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}')
step "Dependabot alerts" gh api -X PUT "repos/$REPO/vulnerability-alerts"
step "Dependabot security updates" gh api -X PUT "repos/$REPO/automated-security-fixes"
step "Private vulnerability reporting" gh api -X PUT "repos/$REPO/private-vulnerability-reporting"
step "Actions: read-only default token, no PR approval by Actions" gh api -X PUT "repos/$REPO/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
step "Description and topics" gh repo edit "$REPO" --description "Open-source infrastructure, service and website monitoring. Agents for Linux, Windows, macOS and Docker." --add-topic monitoring --add-topic observability --add-topic nextjs --add-topic self-hosted --add-topic docker --add-topic open-source
step "Protect release tags (v*)" gh api -X POST "repos/$REPO/rulesets" --input .github/rulesets/protect-tags.json
step "Fork PR workflows need approval" gh api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" -f approval_policy=all_external_contributors
step "Only GitHub-owned and verified Actions" gh api -X PUT "repos/$REPO/actions/permissions" -F enabled=true -f allowed_actions=selected
step "Selected actions" gh api -X PUT "repos/$REPO/actions/permissions/selected-actions" -F github_owned_allowed=true -F verified_allowed=true
step "CodeQL default setup (extended queries)" gh api -X PATCH "repos/$REPO/code-scanning/default-setup" -f state=configured -f query_suite=extended -f 'languages[]=javascript-typescript'
step "Require sign-off on web commits" gh api -X PATCH "repos/$REPO" -F web_commit_signoff_required=true
