# Self-hosted runner security

This public repository runs CI only on self-hosted runners. These are the controls that keep untrusted code away from them and away from the release signing key.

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

- The release job runs only from `main`, only by hand, in the `release` environment, on a runner labeled `pocketpal-release`; it writes the key under `umask 077`, builds with fresh Gradle and yarn caches and deletes the key and caches afterwards.

- No other workflow names the release runner, the `release` environment or the release secrets.

## The release runner

- The `pocketpal-release` runner must be registered as an ephemeral (single-job) runner on a fresh machine or a separate OS user, right before a release, and removed after it.

- It must never be the pull-request runner (`pocketpal-ci`), whose machine account runs code from pull requests.

- Until one is registered, the release job waits in the queue.

## Known limits

- Pull-request jobs from this repository's branches share the `pocketpal-ci` runner and its Gradle and yarn caches. Only people with write access can push those branches.

- The organization is on GitHub's free plan, which has no runner groups, so a runner label cannot be limited to one workflow. The job-started hook and the guard test cover that instead.
