# Self-hosted runner security

This public repository runs pull-request CI only on self-hosted runners; the signed release runs on a GitHub-hosted single-use runner. These are the controls that keep untrusted code away from them and away from the release signing key.

## Controls enforced by GitHub or the runner (not by workflow files)

| Control | Where it is set | What it stops |
|---|---|---|
| Fork pull request runs need a maintainer's approval for every outside contributor | Repository setting "Approval for running fork pull request workflows": `all_external_contributors` | A fork's edited workflow running on the runner without review |
| Job-started hook `scripts/ci/runner-job-started.sh` | Runner `.env`: `ACTIONS_RUNNER_HOOK_JOB_STARTED` | Any `pull_request_target` job, and any pull request job whose head is in a fork, even after approval and even if the workflow file was edited |
| Only GitHub-owned actions may run | Repository Actions setting "Allow select actions" | Third-party actions |
| Signing secrets exist only in the `release` environment | Repository environment `release`, deployment branches: `main` only; no repository-level secrets | Any branch other than `main` reading the signing key |

## Controls in the workflow files (checked by `scripts/__tests__/release-workflow.test.js`)

- Every pull-request job skips pull requests from forks.

- Every checkout sets `persist-credentials: false`, so no token stays in `.git/config` for install or build scripts.

- Every action is pinned to a full commit SHA.

- Workflows default to `contents: read`; only the release job may write.

- The release job runs only from `main`, by hand or from `nightly-release.yml` (owner order in #291: 00:00 Dallas time, only when `main` changed since the last release, at most 1 per day), in the `release` environment (`nightly-release.yml` calls it with `secrets: inherit`, without which a called job sees no environment secret), on a GitHub-hosted runner (a fresh single-use VM per job); it runs lint, typecheck and unit tests before the key exists, writes the key under `umask 077`, builds with fresh Gradle and yarn caches and deletes the key and caches afterwards.

- No other workflow names the release runner, the `release` environment or the release secrets.

## The release runner

- Since #291 the release job runs on `ubuntu-latest`, a GitHub-hosted VM that exists for 1 job only, so no pull-request code ever ran on it and no runner has to be registered by hand.

- It must never be the pull-request runner (`pocketpal-ci`), whose machine account runs code from pull requests.

## Known limits

- Pull-request jobs from this repository's branches share the `pocketpal-ci` runner and its Gradle, compiler (ccache), Metro and yarn caches. Only people with write access can push those branches, and the signed release uses none of these caches.

- The organization is on GitHub's free plan, which has no runner groups, so a runner label cannot be limited to one workflow. The job-started hook and the guard test cover that instead.
