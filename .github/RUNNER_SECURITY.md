# Runner security

This public repository runs pull-request checks and the signed release on GitHub-hosted runners, a fresh single-use VM per job. Only the phone checks, started by hand, use self-hosted runners. These are the controls that keep untrusted code away from the self-hosted runners and away from the release signing key.

## Controls enforced by GitHub or the runner (not by workflow files)

| Control | Where it is set | What it stops |
|---|---|---|
| Fork pull request runs need a maintainer's approval for every outside contributor | Repository setting "Approval for running fork pull request workflows": `all_external_contributors` | A fork's edited workflow running on the runner without review |
| Job-started hook `scripts/ci/runner-job-started.sh` | Runner `.env`: `ACTIONS_RUNNER_HOOK_JOB_STARTED` | Any `pull_request_target` job, and any pull request job whose head is in a fork, even after approval and even if the workflow file was edited |
| Only GitHub-owned actions may run | Repository Actions setting "Allow select actions" | Third-party actions |
| Signing secrets exist only in the `release` environment | Repository environment `release`, deployment branches: `main` only; no repository-level secrets | Any branch other than `main` reading the signing key |

## Controls in the workflow files (checked by `scripts/__tests__/release-workflow.test.js`)

- Every pull-request job skips pull requests from forks.

- No workflow that a pull request starts uses a self-hosted runner (checked by `scripts/__tests__/ci-workflow.test.js`).

- Every checkout sets `persist-credentials: false`, so no token stays in `.git/config` for install or build scripts.

- Every action is pinned to a full commit SHA.

- Workflows default to `contents: read`; only the release job may write.

- The release job runs only from `main`, by hand or from `nightly-release.yml` (owner order in #291: 00:00 Dallas time, only when `main` changed since the last release, at most 1 per day), in the `release` environment (`nightly-release.yml` calls it with `secrets: inherit`, without which a called job sees no environment secret), on a GitHub-hosted runner (a fresh single-use VM per job); it runs lint, typecheck and unit tests before the key exists, writes the key under `umask 077`, builds with fresh Gradle and yarn caches and deletes the key and caches afterwards.

- No other workflow names the release runner, the `release` environment or the release secrets.

## The release runner

- Since #291 the release job runs on `ubuntu-latest`, a GitHub-hosted VM that exists for 1 job only, so no pull-request code ever ran on it and no runner has to be registered by hand.

- It must never be a self-hosted runner that ran code from pull requests, such as the former pull-request runner (`pocketpal-ci`).

## Known limits

- Pull-request jobs from this repository's branches run on GitHub-hosted runners, so no job finds files or caches of another. An Android build therefore compiles everything each time.

- The organization is on GitHub's free plan, which has no runner groups, so a runner label cannot be limited to one workflow. The job-started hook and the guard test cover that instead.
