# Branch and tag protection

Basic repository protection is **enabled**. Both repositories are public on a
free plan, so the branch-protection and rulesets APIs are available.

## What is protected

| Repository | Ref | Protection |
|---|---|---|
| `anya12forger12-max/gp-crash-platform` | `main` | force pushes and branch deletion blocked |
| `anya12forger12-max/gp-crash-platform` | `feat/aviator-protocol-adapter` | force pushes and branch deletion blocked |
| `anya12forger12-max/aviator-crash` | `apk-release` | force pushes and branch deletion blocked |
| `anya12forger12-max/gp-crash-platform` | tags `v*`, `apk-v*`, `web-v*` | ruleset blocks creation, deletion and force-updates |

Required reviews and required status checks are deliberately **not** enabled.
Release automation pushes with the repository owner credential; requiring a
review or a check would either block every automated commit or require a bypass
actor that defeats the protection. CI still runs on every push and PR, and the
`secrets` job fails the build on leaked credentials.

## Applied settings

```bash
gh api --method PUT repos/OWNER/REPO/branches/BRANCH/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "contexts": [] },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": false,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 0
  },
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": false,
  "restrictions": null
}
JSON
```

```bash
gh api --method POST repos/OWNER/REPO/rulesets --input - <<'JSON'
{
  "name": "Protect release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "exclude": [],
      "include": ["refs/tags/v*", "refs/tags/apk-v*", "refs/tags/web-v*"]
    }
  },
  "rules": [
    { "type": "creation" },
    { "type": "deletion" },
    { "type": "non_fast_forward" }
  ],
  "bypass_actors": []
}
JSON
```

## Verify

```bash
for branch in main feat/aviator-protocol-adapter; do
  gh api "repos/anya12forger12-max/gp-crash-platform/branches/$branch/protection" \
    --jq '.allow_force_pushes.enabled, .allow_deletions.enabled'
done
gh api repos/anya12forger12-max/aviator-crash/branches/apk-release/protection \
  --jq '.allow_force_pushes.enabled, .allow_deletions.enabled'
gh api repos/anya12forger12-max/gp-crash-platform/rulesets \
  --jq '.[].id' # GET the returned ruleset to see conditions and rules
```

Expected branch output is `false false` for every protected branch. The tag
ruleset is `active` and its full record includes the three `refs/tags/...`
patterns and the `creation`, `deletion` and `non_fast_forward` rules.

## Compensating controls

- `ci.yml` job `secrets` runs gitleaks across the full git history on every
  push and pull request, plus a high-confidence pattern scan over tracked files
  and a check that no keystore, private key, `key.properties` or `.env` is
  tracked. The job fails the build rather than only annotating.
- `.gitignore` excludes `*.jks`, `*.keystore`, `*.pem`, `key.properties`,
  `local.properties` and `.env*`.
- The live launcher loads secrets from a mode-600 file outside the repository;
  `scripts/runtime-launcher-check.sh` fails if inline secrets return.
