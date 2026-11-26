# Branch protection (blocked on plan)

Branch protection and rulesets are **not currently enabled**, and cannot be on
this repository's plan.

GitHub returns, for both the branch-protection and the rulesets API:

```
403 Upgrade to GitHub Pro or make this repository public to enable this feature.
```

This repository is private on a free plan, so neither is available. Until that is
resolved:

- nothing prevents a **force-push to `main`**;
- a **branch can be deleted**;
- CI is **advisory**, not required — a red build does not block a push;
- there are **no required reviews** and no code owners.

The API calls below are the exact ones used. They are verified to return 403
today, and will apply unchanged once the account is upgraded to **GitHub Pro**
(or the repository is made public, which is the other option GitHub offers and is
not recommended given the licensing position in the README).

## 1. Enable the branch rule

```bash
gh api --method PUT repos/OWNER/REPO/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["secrets", "static", "test", "detection", "migrations", "dockerfiles", "build", "dependencies"]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": true,
    "required_approving_review_count": 1
  },
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
```

## 2. Turn on the secret-scanning features that are currently inert

The `security_and_analysis` PATCH below returns **HTTP 200** on this repository
but does nothing — verified by reading back, which reported
*"Secret scanning is disabled on this repository."* Do not trust the status code
here; verify the alerts endpoint instead.

```bash
gh api --method PATCH repos/OWNER/REPO \
  -f 'security_and_analysis[secret_scanning][enabled]=true' \
  -f 'security_and_analysis[secret_scanning_push_protection][enabled]=true' \
  -f 'security_and_analysis[secret_scanning_non_provider_patterns][enabled]=true'
```

Verify it is genuinely active:

```bash
gh api repos/OWNER/REPO/secret-scanning/alerts   # 200 + [] = live
                                             # 404 + "disabled" = inert
```

## 3. Verify

```bash
gh api repos/OWNER/REPO/branches/main/protection --jq \
  '.required_status_checks.contexts, .allow_force_pushes, .allow_deletions'
```

Expect the eight job names, `false`, and `false`.

## Compensating controls in force today

Because the above cannot be enabled:

- `ci.yml` job **`secrets`** runs gitleaks on the commits in each `main` push or
  pull request, plus a high-confidence pattern scan over tracked files at HEAD
  and a check that no keystore, private key, `key.properties`, or `.env` is
  tracked. This is the real control, not the API setting. It is **not** a
  full-history scan: a secret pushed directly to a feature branch and removed
  before a PR will not be seen here. Run `gitleaks detect` locally in a full
  clone if historical exposure must be ruled out.
- The same job fails the build rather than only annotating, so a leaked
  credential blocks the pipeline (though not a push, without branch protection).
- `.gitignore` excludes `*.jks`, `*.keystore`, `*.pem`, `key.properties`,
  `local.properties`, and `.env*`; this was verified before the first push.
