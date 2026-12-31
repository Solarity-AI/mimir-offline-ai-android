# Agent Instructions

This repository is a hardened Android fork of [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai).

These rules are for people and AI agents who pick up issues here.

## Work unit

- 1 issue = 1 branch = 1 pull request.

- Branch names: `feat/<issue>-<slug>` or `fix/<issue>-<slug>`, from the latest `main`.

- The pull request body says `Fixes #<issue>` and how the change was tested.

- Commit messages follow Conventional Commits with type `feat`, `fix`, `docs` or `chore`; end the subject with `(#<issue>)`.

## Before opening a pull request

- `yarn lint`, `yarn typecheck` and `yarn test` pass. Pull requests with failing CI are not merged.

- Kotlin changes compile: `cd android && ./gradlew :app:compileProdDebugKotlin`, and their JVM tests pass with `:app:testProdDebugUnitTest`.

- One logical change. Follow the existing pattern for what you change; don't add parallel stores or registries.

- Edit only `src/locales/en.json`; other locales are translated later.

- A bug fix comes with a regression test that fails before the fix.

- The `Fix proof` check runs the tests you add or change on the old and the new code. It refuses the pull request when all of them pass on the old code too, or when a bug fix has no test. Try it first: `node scripts/ci/fix-proof.js --base origin/main`.

- If no test can show the change, or only a Kotlin test does (the check runs no Kotlin tests), say why in the pull request text: `No regression test: <reason>`.

- Never claim a check you didn't run.

- Data pages: a page whose list or table can grow past about 20 items ships with every data operation that fits its data: search, filters, sorting, grouping, paging or "show more", a count ("12 of 340"), bulk actions and filter state kept in the address; check this whenever such a page is built or changed.

- Every new model goes into 1 of the 6 cards on the Models page (Uncensored or Censored × Small, Medium or Large); no model row appears outside them. `src/screens/Simple/__tests__/sizeCards.test.tsx` enforces it.

## New services the fork allows

The fork plan adds these modules; new code for them goes in their own folders:

| Folder | Purpose |
|---|---|
| `src/services/capability/` | Backend ladder, quarantine and crash sentinel |
| `src/utils/memoryEstimator.ts` | Memory planner (admit, shrink or reject a load) |
| `src/services/downloads/` | Transactional, verified model downloads |
| `scripts/s25/` | Galaxy S25 gate harness |

## Device issues

- An issue labeled `needs-device: s25` merges only with a Galaxy S25 gate report attached to the pull request (from `scripts/s25/run-gates.sh` or the `device-gates` workflow).

- Without a paired phone, say "device gate not run" in the pull request; the gate is then recorded on the MVP device-gate issue.

- An issue labeled `needs-device: test` runs only on the 3 test devices (Pixel 10, Galaxy A15, Samsung tablet SM-X940), never on a personal phone; `scripts/s25/devices.ts` holds the list. Without a reachable test device, write "device gate not run" on the issue and stop.

## Public repository rules

- No personal information anywhere: no emails, machine names, hostnames, local absolute paths, tokens or internal links in code, docs, commits, issues or CI logs.

- Commit with a noreply address, such as GitHub's `<id>+<login>@users.noreply.github.com`. The commit hook and the `Fix proof` check refuse any other author or committer email.

- No AI credit lines in commits or pull requests.

- Keep upstream's MIT `LICENSE` unchanged and keep the upstream credit in `README.md` and `NOTICE.md`.

## More

- Before a product change, read who the app is for and what we never build: [docs/PRODUCT.md](docs/PRODUCT.md).

- Before a screen change, read how it looks: [DESIGN.md](DESIGN.md).

- Before a security change, read what it protects and which changes need the owner: [docs/SECURITY.md](docs/SECURITY.md).

- Labels: [docs/LABELS.md](docs/LABELS.md).

- E2E builds and specs: [e2e/README.md](e2e/README.md).
