# Mimir phase 1 · Catalog: step plan

This plan covers phase 1 only of the 5-phase plan approved on 2026-12-22. It has 25 steps, each 1 build job, and 5 of them need a test device.

**Rule for phone tests:** they run only on the 3 test devices (Pixel 10, Galaxy A15, Samsung tablet SM-X940), never on a personal phone.

# Part 1 · Summary (3 minutes)

## Result

- Phase 1 delivers what was approved: 60 default models (30 censored, 30 uncensored), 10 per card, with badges and a kind filter. Each model is tested on a test device before it is listed.
- It is larger than the approved estimate of 1 to 2 days: 3 to 4 days with 2 job lanes (my estimate, not measured). 3 things were not in that estimate:
  1. The device test accepts 1 phone model today, and that model is not a test device. It has no image, audio or video check.
  2. A download does not hold its pinned hash today: when the server names another hash, the app takes the server's.
  3. About 140 model-on-device tests: 60 models, Small on 3 devices, Medium and Large on 2.

## The 25 steps at a glance

| Block | Steps | You get | Test device |
|---|---|---|---|
| A · Test devices and engine | 1 to 3 | The harness accepts the 3 test devices and refuses every other device; engine 0.13.0 | Step 3: Pixel 10 |
| B · Catalog file | 4 to 6 | Kind fields, seat map, the 2 categories in 1 file | none |
| C · Downloads | 7 to 9 | A pinned file stays pinned; model and projector in 1 tap | none |
| D · Device test | 10 to 13 | 1 text reply, 1 reply per extra kind, speed floor, no memory stop | none |
| E · The current 33 | 14, 15 | 11 uncensored image and omni seats; all 33 measured | Step 15: Pixel 10, Galaxy A15, tablet SM-X940 |
| F · Models page | 16, 17, 24 | Badges, kind filter with count, "Tested on" line | none |
| G · Censored cards | 18 to 23 | Each censored card filled to 10 | Step 19: all 3 devices. Steps 21 and 23: Pixel 10 and tablet SM-X940 |
| H · Close | 25 | Test: 10 per card and the agreed spread | none |

## Seats per card

Each cell reads text · image · audio · omni.

| Card | Censored | Uncensored |
|---|---|---|
| Small (up to 1.3 GB) | 5 · 5 · 0 · 0 | 7 · 3 · 0 · 0 |
| Medium (up to 3.5 GB) | 4 · 2 · 2 · 2 | 6 · 3 · 0 · 1 |
| Large (up to 5.9 GB) | 5 · 2 · 0 · 3 | 6 · 3 · 0 · 1 |
| Total | 14 · 9 · 2 · 5 | 19 · 9 · 0 · 2 |

The totals are the approved ones (review point 1 of the 5-phase plan). The split per card is this plan's proposal: it follows where the approved candidate table has models.

## 8 decisions this plan takes

| # | Decision | Reason |
|---|---|---|
| 1 | Seats per card as in the table above | The candidate table has no Small audio or omni model |
| 2 | Speed floors: Small 4, Medium 3, Large 2 tokens per second (phone processor, 4 threads) | No floor exists today. These are my starting values; step 15 measures the 33 current models before a floor costs a seat |
| 3 | A device below a card's memory mark skips that card | The marks are the app's own: 5, 7 and 10 GB of reported memory |
| 4 | The card is set by the chat file alone; storage and fit count chat file + projector | The approved table sorts by chat file size |
| 5 | A model with a projector loads with it from phase 1; the attach button comes in phase 5 | The phone then runs exactly what the device test passed |
| 6 | A pin = file hash + repo revision; a catalog download refuses a different file | Today the server's hash replaces the pin without a word |
| 7 | 23 pull requests (1 per step, 2 pairs share 1), not 1 for the phase | Each step is 1 build job; the nightly release ships main at 00:00 |
| 8 | A model with research-only or special terms is listed only if its terms allow it; else its seat moves to Text and image, then Text only | The approved plan says "check before listing" for Qwen2.5-Omni 3B and MedGemma 2 E4B |

## 5 risks

| # | Risk | What happens |
|---|---|---|
| 1 | Text and audio has 2 seats and 1 confirmed chat model (Voxtral Mini 3B, no license on its page) | Step 20 looks for a 2nd; else 1 seat moves (decision 8) and review point 1 changes |
| 2 | The 5th censored omni seat needs Qwen2.5-Omni 3B (research license) or MedGemma 2 E4B (health terms) | Same as risk 1 |
| 3 | Censored Small image: 5 seats, 5 candidates, 0 spare | 1 failure leaves a seat open, or it moves to text |
| 4 | Uncensored image seats use projectors with modified builds; 2 of the 9 picks are distilled builds | A failed pick goes back to text; the next candidate from the table takes a seat |
| 5 | The plan needs a self-hosted runner that reaches the 3 test devices. On 2026-12-22 no runner of this repository carries the label `test-devices` | Without it steps 3, 15, 19, 21 and 23 write "device gate not run" and nothing new is listed |

## What needs a person

Nothing to start. To change a decision, comment on this file's pull request: decision 1 before step 4, decision 2 before step 10.

# Part 2 · For the agents

## Rules for every step

1. 1 step = 1 issue, 1 branch (`feat/<issue>-<slug>` or `fix/<issue>-<slug>`), 1 pull request with `Fixes #<issue>`, Conventional Commits ending `(#<issue>)`.
2. 2 pairs share 1 issue, 1 branch and 1 pull request: steps 2 + 3 and steps 14 + 15. The 1st step of a pair ends with a pushed branch; the 2nd opens the pull request. No test is ever red on purpose.
3. Before a push: `yarn check:push` and the step's check. A step that touches Kotlin adds `cd android && ./gradlew :app:compileProdDebugKotlin :app:testProdDebugUnitTest`.
4. App text goes only into `src/locales/en.json`; then run `yarn l10n:validate`.
5. Every merged step leaves the app working: the nightly release ships main at 00:00 when it has new commits. No step changes a version.
6. No serial, address, host name or local path goes into a file, issue, pull request or log. Devices are named by model.
7. A device step carries the label `needs-device: test` (step 1 adds it). Without a reachable test device the job writes "device gate not run" on the issue and stops.
8. Line numbers were read at main `5f1a902`. Where they have moved, the symbol name counts.

## How a device step works

1. **Start:** install the test app (e2e APK, `yarn android:build:e2e`) of the commit under test on the named device, start the run, write the run link on the issue, end the job. No job waits for a run.
2. **Collect** (a 2nd short run of the same step): take the report, write the records, open the pull request.
3. **Device state:** on power and Wi-Fi, under 42.0 °C, at least 8 GB free. It downloads 1 model at a time and deletes it after its test. A device that runs all 3 cards downloads up to 214 GB of chat files over the phase.
4. **Pass for 1 model on 1 device:**
   - the chat file and the projector arrive with the pinned size and SHA-256;
   - the model loads;
   - 1 text reply has at least 300 visible characters;
   - each extra kind in `kindsIn` gets 1 reply that holds the expected word;
   - the text reply runs at or above the card's floor (4, 3, 2 tokens per second);
   - 0 new process exits (a low-memory stop is 1 exit);
   - thinking tokens match the `thinking` field (`none` = 0, `always` = more than 0).
5. **Below the mark:** a device below the card's memory mark writes a `below-band` record and loads nothing (`sizeClassForDevice`, `src/utils/recommendedModels.ts` lines 153-166).
6. **Listing:** a model is listed when each of the 3 devices has a record for it, each record is a pass or `below-band`, and at least 1 is a pass.

## Facts this plan rests on

| Topic | Where | Fact |
|---|---|---|
| Catalog | `src/utils/libraryCatalog.ts` lines 39-109 | 30 starred uncensored entries from `e2e/fixtures/verified-candidates.json` plus 3 censored entries written in code |
| Category check | `src/utils/modelDescriptions.ts` lines 190-191 | `isUncensoredCandidate` is true for every row of `sources`, so a censored row added there would count as uncensored |
| Download | `src/screens/Simple/library.ts` line 135, `src/components/RecommendedModelsCard/VerifiedCatalog.tsx` line 99 | The simple page downloads with `enableVision: false`; no projector comes with a model |
| Fit | `library.ts` line 111, `ModelLibrary.tsx` lines 119 and 571, `Models.tsx` line 78 | Fit checks leave the projector out |
| Pin | `android/app/src/main/java/com/pocketpalai/download/DownloadEngine.kt` lines 377-383 | `learnHash` replaces the expected hash with the server's |
| Harness | `scripts/s25/verify-models.ts` lines 178-196 | `identify` accepts 2 emulator sizes and 1 phone model; every other device stops with exit 2 |
| Harness | `scripts/s25/`, `src/__automation__/` | No image, audio or video path exists |
| Details | `src/screens/Simple/ModelLibrary.tsx` lines 443-447 | Every catalog model shows "Not verified with Mimir" (`src/utils/verifiedModels.ts` is empty) |
| Counts in tests | `sizeCards.test.tsx`, `categoryCards.test.tsx`, `libraryCatalog.test.ts`, `verified-candidates.test.ts` | Literal counts: "33 of 33", "30 models", "3 models", 20 per pool, 60 models, 61 files |
| Engine | `package.json` line 58, `patches/llama.rn+0.13.0-rc.11.patch`, `scripts/postinstall.sh` line 4 | The patch file carries the version in its name; a failed hunk stops the install |

## Steps

### Step 1 · The 3 test devices in the harness
- After: none.
- Files:
  - new `scripts/s25/devices.ts` (the 3 test devices, the 2 emulator sizes, `identify`, the memory marks);
  - `scripts/s25/verify-models.ts` (`identify`, lines 178-196, moves out; the pool rule, lines 397-404, uses the marks; each record gains `engine`, the llama.rn version, line 465);
  - `scripts/s25/build-verified-list.ts` (line 37: allow the `engine` key);
  - `scripts/s25/__tests__/fixtures/fake-adb.js` (lines 139-146: model code and memory come from `FAKE_ADB_*` variables);
  - `docs/device-gates.md` (lines 162-164);
  - `docs/LABELS.md` and `AGENTS.md` (label `needs-device: test`).
- Test file: new `scripts/s25/__tests__/devices.test.ts`; `scripts/s25/__tests__/verify-models.test.ts`; `scripts/s25/__tests__/build-verified-list.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/devices.test.ts scripts/s25/__tests__/verify-models.test.ts scripts/s25/__tests__/build-verified-list.test.ts`. It passes when:
  - Pixel 10, Galaxy A15 (`SM-A155…` or `SM-A156…`) and `SM-X940…` map to `pixel-10`, `galaxy-a15` and `galaxy-tab-sm-x940`;
  - every physical device outside the list ends with exit 2 and 0 result files (the test uses the phone code the harness accepts today);
  - a device below a card's mark gets 0 models of that card.
- Test device: none.

### Step 2 · Engine update to llama.rn 0.13.0
- After: none. Ends with a pushed branch; step 3 opens the pull request.
- Files:
  - `package.json` (line 58);
  - `yarn.lock` (lines 6422-6425);
  - `patches/llama.rn+0.13.0-rc.11.patch` renamed to `patches/llama.rn+0.13.0.patch`, hunks rebased where they no longer apply;
  - `docs/UPSTREAM_README.md` (line 270);
  - `ios/Podfile.lock` (lines 69 and 3087, written by `pod install` on a Mac; a job on another system says in the pull request that they are stale);
  - `__mocks__/external/llama.rn.ts` only if `yarn typecheck` asks for a new export.
- Test file: new `scripts/__tests__/llamarn-version.test.js`.
- Check: `yarn jest scripts/__tests__/llamarn scripts/__tests__/ggml-vendor-names scripts/__tests__/android-ladder-coverage scripts/__tests__/hexagon-sdk-coverage scripts/__tests__/verify-android-payload scripts/__tests__/ios-llama-metal scripts/__tests__/upstream-diff`, `yarn typecheck` and the 2 Kotlin commands. The new test passes when `package.json`, `yarn.lock` and the patch file name hold the same version.
- Test device: none.

### Step 3 · Engine phone check
- After: 1, 2 (same branch as step 2).
- Run: the test app from the step-2 branch on the Pixel 10, then `node scripts/s25/cli.ts verify-models --model small-01 --limit 1 --device "$ANDROID_SERIAL" --out <new folder>`. Exit 0.
- Files: new `e2e/baselines/engine/pixel-10.json` (the record); new `scripts/s25/__tests__/engine-evidence.test.ts`.
- Test file: `scripts/s25/__tests__/engine-evidence.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/engine-evidence.test.ts`. It passes when the record says `pass: true`, device `pixel-10`, `engine` equal to the version in `package.json`, and 3 answers that meet `passes()` in `src/utils/longAnswerProof.ts`.
- Test device: Pixel 10.

### Step 4 · Kind fields, kind classes and seat map
- After: none.
- Files:
  - `e2e/fixtures/verified-candidates.json` (`version` 2; top-level `seats` = the table in Part 1; each of the 60 entries gains `category: "uncensored"`, `kindsIn: ["text"]`, `kindsOut: ["text"]`, `projector: null`);
  - new `src/utils/modelKinds.ts` (`kindClass`, `kindsOf`, `badgesFor`, `spreadOf`, `seatGaps`, the approved totals);
  - `src/utils/recommendedModels.ts` (lines 33-49: optional `kindsIn`, `kindsOut`, `thinking`, `tools`, `sampler`, `projector`, `revision`, `testedOn`).
- Field rules:
  - `kindsIn` holds text and only text, image, audio or video;
  - `kindsOut` is `["text"]`;
  - `thinking` is none, switch or always;
  - `tools` is true or false;
  - `projector` is null or `hfRepo`, `hfFilename`, `size`, `sha256`, `revision`;
  - `sampler` holds `temperature`, optional `top_p`, `top_k`, `min_p`, `repeat_penalty`, and `source`;
  - `revision` is 40 hex characters.
- Kind class: image + audio = omni; audio = audio; image (with or without video) = image; else text.
- Test file: new `src/utils/__tests__/modelKinds.test.ts`; `scripts/s25/__tests__/verified-candidates.test.ts`.
- Check: `yarn jest src/utils/__tests__/modelKinds.test.ts scripts/s25/__tests__/verified-candidates.test.ts`. It passes when:
  - each of the 6 seat rows sums to 10;
  - the seat totals are 14, 9, 2, 5 and 19, 9, 0, 2;
  - `kindClass` returns text, image, image, audio, omni for the 5 sample inputs;
  - an entry with an unknown kind, a `kindsOut` other than text, or a projector without its 5 fields is rejected.
- Test device: none.

### Step 5 · The 2 categories come from the catalog file
- After: 4.
- Files:
  - `e2e/fixtures/verified-candidates.json` (3 entries `c-small-01`, `c-medium-01`, `c-large-01`: the Qwen2.5 files now in `src/utils/libraryCatalog.ts` lines 39-64, `category: "censored"`, `star: true`);
  - `src/utils/libraryCatalog.ts` (lines 67-109: no `standard` list; category and kind fields come from the entry);
  - `src/utils/modelDescriptions.ts` (3 new rows; lines 190-191: `isUncensoredCandidate` is true only for uncensored rows);
  - `src/locales/en.json` (`models.descriptions`: 3 keys with the 3 texts from `libraryCatalog.ts`);
  - `scripts/s25/verify-models.ts` (lines 397-404: the long-answer pool takes uncensored entries only).
- Test file: `src/utils/__tests__/libraryCatalog.test.ts`; `scripts/s25/__tests__/verified-candidates.test.ts`; `src/screens/Simple/__tests__/sizeCards.test.tsx`.
- Check: `yarn jest` on these 3 files and `src/screens/Simple/__tests__/categoryCards.test.tsx`. It passes when:
  - `LIBRARY_CATALOG` holds the same 33 SHA-256 values as before;
  - the fixture holds 63 models and 64 pinned files;
  - a downloaded censored catalog file stays in the Censored card (new test; it fails if `isUncensoredCandidate` stays as it is);
  - the page still reads "33 of 33".
- Test device: none.

### Step 6 · Fields for the 33 current entries
- After: 5.
- Files: `e2e/fixtures/verified-candidates.json` (`thinking`, `tools`, `sampler`, `revision` for the 33 listed entries, read from each model page and chat template).
- Test file: `scripts/s25/__tests__/verified-candidates.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/verified-candidates.test.ts`. It passes when every listed entry (`star` true, `excluded` false) has the 4 fields with valid values, and `sampler.source` is the page the numbers came from or `"default"`.
- Test device: none.

### Step 7 · A pinned download stays pinned
- After: 4.
- Files:
  - `android/app/src/main/java/com/pocketpalai/download/DownloadEngine.kt` (`learnHash`, lines 377-383: a pinned row fails with the hash error when the server names another hash);
  - the stored download row and the native module (a `pinned` flag with its migration);
  - `src/specs/NativeDownloadModule.ts`;
  - `src/services/downloads/DownloadManager.ts` (lines 692-699);
  - `src/utils/types.ts` (`ModelFile.pinned`);
  - `src/utils/recommendedModels.ts` (`toRecommendedDownloadPair`, lines 234-287: catalog files are pinned and use `revision` in the URL);
  - `src/config/urls.ts` (line 119: optional revision, default `main`).
- Test file: `android/app/src/test/java/com/pocketpalai/download/DownloadEngineTest.kt`; `src/services/downloads/__tests__/DownloadManager.test.ts`; `src/config/__tests__/urls.test.ts`; `src/utils/__tests__/recommendedModels.test.ts`.
- Check: `cd android && ./gradlew :app:testProdDebugUnitTest --tests "*DownloadEngineTest*"` and `yarn jest src/services/downloads/__tests__/DownloadManager.test.ts src/config/__tests__/urls.test.ts src/utils/__tests__/recommendedModels.test.ts`. They pass when:
  - a pinned download whose server hash differs fails and keeps no file (this test fails on today's code);
  - a download without a pin still takes the server's hash;
  - a catalog file starts pinned and a search result does not;
  - a catalog URL holds the entry's revision.
- Test device: none.

### Step 8 · Model and projector in 1 tap
- After: 4, 7.
- Files:
  - `src/utils/recommendedModels.ts` (`toRecommendedDownloadPair`: an entry with a projector gets a 2nd sibling with its own URL, size, SHA-256 and `ggufRole: 'projector'`);
  - `src/screens/Simple/library.ts` (line 111 fit, line 135 `download`);
  - `src/screens/Simple/ModelLibrary.tsx` (`catalogRow`, lines 114-139; storage, lines 160 and 174; search results at line 571 keep today's behavior);
  - `src/screens/Simple/Models.tsx` (lines 78, 135-138, 251);
  - `src/components/RecommendedModelsCard/VerifiedCatalog.tsx` (lines 92-99).
- Test file: new `src/screens/Simple/__tests__/pairDownload.test.tsx`; `src/utils/__tests__/recommendedModels.test.ts`; `src/screens/Simple/__tests__/Models.test.tsx`.
- Check: `yarn jest` on these 3 files. For a sample entry with a projector it passes when:
  - 1 tap calls `downloadHFModel` 1 time with 2 siblings and `{enableVision: true}`;
  - the row shows chat file + projector bytes;
  - the storage check and the fit label count the 2 files;
  - the size card still comes from the chat file alone;
  - a text entry still downloads 1 file with `{enableVision: false}` (`Models.test.tsx` lines 146, 177, 260 stay).
- Test device: none.

### Step 9 · Pair: progress, ready, cancel, delete
- After: 8.
- Files:
  - `src/store/ModelStore.ts` (`cancelDownload`, line 2480, and the projector cleanup near line 5080 cover a projector that is still downloading; a helper says when a pair is complete);
  - `src/screens/Simple/Models.tsx` (lines 281-315: auto-start waits for the pair; the progress bar no longer reads `activeDownloads[0]`);
  - `src/screens/Simple/ModelLibrary.tsx` (lines 161-163: 1 progress value for the 2 files, by bytes);
  - `src/screens/Simple/library.ts` (`activate`, from line 139).
- Test file: `src/screens/Simple/__tests__/pairDownload.test.tsx`; `src/store/__tests__/ModelStore.test.ts`.
- Check: `yarn jest src/screens/Simple/__tests__/pairDownload.test.tsx src/store/__tests__/ModelStore.test.ts`. It passes when:
  - with the chat file done and the projector at 50%, the row shows progress and the model does not load;
  - with the 2 files done, `initContext` loads with the projector;
  - cancel stops the 2 downloads;
  - deleting the model removes the 2 files;
  - a text model behaves as before.
- Test device: none.

### Step 10 · Catalog check in the test app: text reply
- After: 4.
- Files:
  - new `src/__automation__/catalogCheck.ts`;
  - `src/__automation__/longAnswer.ts` (`stage` and `clearOwned`, lines 43-122, exported and able to hold 2 files);
  - `index.js` (lines 24-28: run name `mimir-catalog-check`);
  - `android/app/src/main/java/com/pocketpalai/testmode/BackgroundProofService.kt` (line 135: the 2nd run name, e2e flavor only);
  - new `e2e/fixtures/catalog-check.json` (floors 4, 3, 2; the text prompt; 300 characters; token caps).
- Test file: new `src/__automation__/__tests__/catalogCheck.test.ts`; `src/__automation__/__tests__/longAnswer.test.ts`; `android/app/src/test/java/com/pocketpalai/testmode/BackgroundProofServiceTest.kt`.
- Check: `yarn jest src/__automation__/__tests__/catalogCheck.test.ts src/__automation__/__tests__/longAnswer.test.ts` and `cd android && ./gradlew :app:testProdDebugUnitTest --tests "*BackgroundProofServiceTest*"`. They pass when:
  - a config whose pins differ from the catalog file is refused;
  - a good run writes load seconds and 1 text reply (characters, tokens per second, thinking tokens, stop reason) with no prompt and no answer text;
  - the staged files are gone after the run;
  - the prod flavor refuses the run name.
- Test device: none.

### Step 11 · Catalog check in the test app: image, audio and video replies
- After: 3, 10.
- Files:
  - `src/__automation__/catalogCheck.ts`;
  - new `e2e/fixtures/catalog-media/image.png`, `audio.wav`, `video.mp4` (own work, each under 1 MB, each showing or saying 1 expected word);
  - `e2e/fixtures/catalog-check.json` (size, SHA-256, prompt and expected word per file).
- Note: read the message types of llama.rn 0.13.0 in `node_modules/llama.rn` before writing the 3 requests. The host pushes the media files; the app checks their SHA-256.
- Test file: `src/__automation__/__tests__/catalogCheck.test.ts`.
- Check: `yarn jest src/__automation__/__tests__/catalogCheck.test.ts`. With the llama.rn mock it passes when:
  - an entry with image in `kindsIn` loads its projector and sends 1 request with 1 image part, and the same holds for audio and video;
  - a media file with a wrong SHA-256 stops the run;
  - `hit` is true only when the reply holds the expected word;
  - a `thinking: none` entry that returns thinking tokens fails.
- Test device: none.

### Step 12 · Catalog check on the host: command, pass rules, records
- After: 1, 10, 11.
- Files:
  - new `scripts/s25/catalog-check.ts`;
  - `scripts/s25/verify-models.ts` (export `bridge`, `withReconnect`, `ready` and the exit tracking);
  - `scripts/s25/commands.ts` (lines 95-97 and 170);
  - `scripts/s25/__tests__/fixtures/fake-adb.js`;
  - `docs/device-gates.md` (new section).
- Commands:
  - `node scripts/s25/cli.ts catalog-check --device "$ANDROID_SERIAL" --category <censored, uncensored or all> --class <small, medium, large or all>`, with optional `--model <id>`, `--resume`, `--out <folder>`. Exit 0 = every seat of the selection has a pass, 1 = seats open, 2 = could not run. The run walks each seat group in rank order and stops at the seat count, so a reserve is tested only when a higher rank fails.
  - `node scripts/s25/cli.ts catalog-evidence --from <folder> --write`. It copies only valid records to `e2e/baselines/catalog/<device>/<id>.json`, then sets `star` and `testedOn` in the catalog file: per category, card and kind class, the 1st entries by rank whose records pass, up to the seat count. It prints every open seat and exits 1 when a seat is left.
- Record: pins, device (slug, kind, memory), app (version, commit, flavor), `engine`, date, load, `replies` (kind, characters, tokens per second, seconds, peak memory, stop, `hit`), `newExits` with reasons, `pass`; or `skip: "below-band"`. Measurements only.
- Test file: new `scripts/s25/__tests__/catalog-check.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/catalog-check.test.ts`. With the fake adb it passes when:
  - a good run gives a pass;
  - speed under the floor, a kind without `hit`, or a new process exit gives a fail (the exit reason is kept);
  - a device under the mark gives `below-band`;
  - a device outside the list gives exit 2 and 0 records;
  - `--resume` continues after a dropped connection;
  - `catalog-evidence` refuses an edited record and stars by seat and rank.
- Test device: none.

### Step 13 · Catalog check in the device workflow
- After: 12.
- Files: `.github/workflows/device-gates.yml` (inputs `suite`: gates or catalog; `device`: pixel-10, galaxy-a15 or galaxy-tab-sm-x940; `category`; `class`; `models`; a job `catalog` on the runner label `test-devices`; 1 concurrency group per device; artifact `catalog-check-<device>`); `docs/device-gates.md`.
- Test file: new `scripts/__tests__/device-gates-workflow.test.js` (same pattern as `scripts/__tests__/release-workflow.test.js`).
- Check: `yarn jest scripts/__tests__/device-gates-workflow.test.js`. It passes when:
  - the `catalog` job starts only by hand, only in this repository and only on the label `test-devices`;
  - `device` offers exactly the 3 slugs;
  - the serial comes from the runner's environment, and the file holds no serial, address or host name;
  - the existing `gates` job is unchanged.
- Test device: none.

### Step 14 · Uncensored image and omni seats: projector pins
- After: 6, 9, 12. Ends with a pushed branch; step 15 opens the pull request.
- Files:
  - `e2e/fixtures/verified-candidates.json` (11 listed uncensored entries get `projector` and their real `kindsIn`);
  - `src/locales/en.json` (descriptions that say a download is text only, for example `small-10`);
  - `scripts/s25/__tests__/verified-candidates.test.ts` (projector files join the pinned-file counts; 1 projector file may serve more than 1 entry).
- 1st picks by rank:
  - Small image: `small-02`, `small-08`, `small-10`;
  - Medium image: `medium-01`, `medium-02`, `medium-03`; Medium omni: `medium-04`;
  - Large image: `large-02`, `large-03`, `large-06`; Large omni: `large-04`.
- Projector source: the maker's own file, else the base model's official file.
- Fallback: an entry that fails its extra reply in step 15 goes back to text. The next uncensored candidate of that kind from the approved table then takes the seat of the lowest-ranked text entry in that card.
- Test file: `scripts/s25/__tests__/verified-candidates.test.ts`; `src/utils/__tests__/modelKinds.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/verified-candidates.test.ts src/utils/__tests__/modelKinds.test.ts`. It passes when every projector pin has its 5 fields and `seatGaps` for uncensored image and omni is empty.
- Test device: none.

### Step 15 · Baseline: the current 33 on the 3 test devices
- After: 3, 13, 14 (same branch as step 14).
- Run: workflow suite catalog on the step-14 branch, category all, class all, 1 run per device.
- Files:
  - new `e2e/baselines/catalog/pixel-10/`, `e2e/baselines/catalog/galaxy-a15/`, `e2e/baselines/catalog/galaxy-tab-sm-x940/` (1 record per model);
  - `e2e/fixtures/verified-candidates.json` (`star`, `testedOn`, written by `catalog-evidence --write`);
  - new `scripts/s25/__tests__/catalog-evidence.test.ts`;
  - `scripts/s25/__tests__/verified-candidates.test.ts` (line 23: `star` follows the records, at most 10 per card);
  - the counts in `sizeCards.test.tsx`, `categoryCards.test.tsx` and `libraryCatalog.test.ts`, only if a seat stays open.
- Stop rule: the run prints each device's memory and cards before it loads a model. The job changes no seat and posts the measured table on the issue in 2 cases:
  - the Pixel 10 or the tablet is below the Large mark;
  - more than 3 of a card's 10 current models miss the floor on a device.
- Test file: `scripts/s25/__tests__/catalog-evidence.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/catalog-evidence.test.ts`. It passes when:
  - every listed entry has 3 records (1 per test device), each a pass or `below-band`, and at least 1 pass;
  - each pass has `hit` true for every extra kind in `kindsIn`;
  - the pins in the records equal the pins in the catalog file;
  - `testedOn` equals what the records say.
  The pull request shows the speed table (model by device).
- Test device: Pixel 10, Galaxy A15 and Samsung tablet SM-X940. Small runs on all 3; Medium and Large run on each device at or above the card's mark (expected: Pixel 10 and the tablet).

### Step 16 · Badges on model cards
- After: 5.
- Files:
  - `src/screens/Simple/ModelLibrary.tsx` (`Row` gains `kinds`; `ModelCard`, lines 258-299: badge row and accessibility label);
  - new `src/screens/Simple/KindBadges.tsx`;
  - `src/utils/modelKinds.ts`;
  - `src/locales/en.json` (`models.kinds`: Text, Image, Audio, Video, Thinking, Tools).
- Test file: new `src/screens/Simple/__tests__/kindBadges.test.tsx`.
- Check: `yarn jest src/screens/Simple/__tests__/kindBadges.test.tsx src/screens/Simple/__tests__/sizeCards.test.tsx` and `yarn l10n:validate`. It passes when:
  - a catalog row shows 1 badge per kind in `kindsIn`, Thinking when `thinking` is switch or always, and Tools when `tools` is true, in the order Text, Image, Audio, Video, Thinking, Tools;
  - the accessibility label names the same badges;
  - a file outside the catalog shows Text, plus Image when the store says it has a projector.
- Test device: none.

### Step 17 · Kind filter with count and kept state
- After: 16.
- Files:
  - new `src/screens/Simple/KindFilter.tsx` (4 chips: Text only, Image, Audio, Video);
  - `src/screens/Simple/modelSections.ts` (`matchesKinds`);
  - `src/screens/Simple/ModelLibrary.tsx` (lines 603-634: the filter joins the search; a card with a match opens as it does for a search; the count);
  - `src/locales/en.json`.
- Note: the existing tests render the page inside a bare `NavigationContainer` (`jest/test-utils.tsx` lines 40-43). Read the route through the route context, not `useRoute`.
- Test file: new `src/screens/Simple/__tests__/kindFilter.test.tsx`; `src/screens/Simple/__tests__/modelSections.test.ts`.
- Check: `yarn jest src/screens/Simple/__tests__/kindFilter.test.tsx src/screens/Simple/__tests__/modelSections.test.ts src/screens/Simple/__tests__/categoryCards.test.tsx src/screens/Simple/__tests__/sizeCards.test.tsx`. It passes when:
  - Image leaves only rows whose kinds hold image, and `library-count` reads "<shown> of <total>";
  - Image + Audio leaves rows with the 2 kinds;
  - Text only leaves rows with text alone;
  - the choice is kept in the Models route parameter `kinds`, and a screen opened with `kinds=image` starts filtered;
  - with search text and a filter set, a row needs the 2 matches;
  - clearing the filter returns the cards opened by hand;
  - no row shows outside the 6 cards.
  The pull request lists each data-page operation of `AGENTS.md` (search, filters, sorting, grouping, paging, count, bulk actions, kept state) with yes or the reason for no.
- Test device: none.

### Step 18 · Censored Small: candidates
- After: 6.
- Files: `e2e/fixtures/verified-candidates.json` (9 entries `c-small-02` to `c-small-10`, `star: false`); `src/utils/modelDescriptions.ts`; `src/locales/en.json`.
- Candidates:
  - text: LFM2.5-230M, Gemma 3 1B, Qwen3-1.7B, Hy-MT2-1.8B (`c-small-01` holds the 5th text seat);
  - image, each with its projector pin: Qwen3.5-0.8B, MiniCPM-V 4.7 1B, SmolVLM2-2.2B, Qwen3-VL-2B-Thinking, Qwen3.5-2B.
- Rules for every candidate step:
  - read each row again on its model page: file name, size, SHA-256, revision, license, release date, kinds, thinking mode, maker's sampler;
  - rank = the order of the approved candidate table;
  - a description is 2 sentences about the model itself and names no other catalog model.
- Test file: `scripts/s25/__tests__/verified-candidates.test.ts`; `src/utils/__tests__/libraryCatalog.test.ts`.
- Check: `yarn jest scripts/s25/__tests__/verified-candidates.test.ts src/utils/__tests__/libraryCatalog.test.ts`. It passes when:
  - each new chat file is at most 1,300,000,000 bytes;
  - pins and license fields are valid;
  - each SHA-256 has a description;
  - `LIBRARY_CATALOG` is unchanged, because unlisted entries do not show.
- Test device: none.

### Step 19 · Censored Small: device run and listing
- After: 9, 15, 18.
- Run: workflow suite catalog on main, category censored, class small, 1 run per device.
- Files:
  - records under `e2e/baselines/catalog/`;
  - `e2e/fixtures/verified-candidates.json` (`star`, `testedOn`);
  - the counts in `src/screens/Simple/__tests__/sizeCards.test.tsx` (lines 85-158 and 223), `categoryCards.test.tsx` (lines 55-66) and `src/utils/__tests__/libraryCatalog.test.ts` (lines 11 and 26).
- Test file: `scripts/s25/__tests__/catalog-evidence.test.ts`; `src/screens/Simple/__tests__/sizeCards.test.tsx`; `src/screens/Simple/__tests__/categoryCards.test.tsx`.
- Check: `yarn jest` on these 3 files and `src/utils/__tests__/libraryCatalog.test.ts`. It passes when:
  - censored Small lists 10 entries: 5 text and 5 image;
  - every listed entry has its 3 records;
  - `entriesOutsideCards(LIBRARY_CATALOG)` is empty;
  - the page count reads the new total.
- Test device: Pixel 10, Galaxy A15 and Samsung tablet SM-X940.

### Step 20 · Censored Medium: candidates
- After: 6.
- Files: the same 3 files as step 18; entries from `c-medium-02`, `star: false`.
- Candidates:
  - text (4 seats): MiniCPM5-2B, LFM2.5-2.6B, SmolLM3-3B, Llama 3.2 3B, Granite 4.1 3B, Phi-4-mini-reasoning, Qwen3-4B-Thinking; `c-medium-01` ranks last;
  - image (2 seats): LFM2.5-VL-3B, Ministral 3 3B, Gemma 3 4B, Qwen3-VL-4B, Qwen3.5-4B;
  - audio (2 seats): Voxtral Mini 3B and 1 more chat model that takes audio, if 1 exists;
  - omni (2 seats): Gemma 4 E2B, Gemma 4 E4B mobile, Qwen2.5-Omni 3B (decision 8).
- Test file: `scripts/s25/__tests__/verified-candidates.test.ts`; `src/utils/__tests__/libraryCatalog.test.ts`.
- Check: as step 18, with a limit of 3,500,000,000 bytes per chat file; every image, audio and omni entry has a projector pin.
- Test device: none.

### Step 21 · Censored Medium: device run and listing
- After: 9, 15, 20.
- Run and files: as step 19, class medium.
- Test file: `scripts/s25/__tests__/catalog-evidence.test.ts`; `src/screens/Simple/__tests__/sizeCards.test.tsx`; `src/screens/Simple/__tests__/categoryCards.test.tsx`.
- Check: as step 19; censored Medium lists 10 entries: 4 text, 2 image, 2 audio, 2 omni. An audio or omni seat that stays open follows decision 8: the seat map and the totals in `src/utils/modelKinds.ts` change in this pull request, and its text names the change for review point 1.
- Test device: Pixel 10 and Samsung tablet SM-X940; Galaxy A15 only if it is at or above the Medium mark.

### Step 22 · Censored Large: candidates
- After: 6.
- Files: the same 3 files as step 18; entries from `c-large-02`, `star: false`.
- Candidates:
  - text (5 seats): Granite 4.0 H Tiny, Qwen3-8B, Nemotron 3.5 Bolt E4B, LFM2.5-8B-A1B, Granite 4.1 8B, Ornith 1.0 9B; `c-large-01` ranks last;
  - image (2 seats): Qwen3-VL-8B, Ministral 3 8B, Qwen3.5-9B;
  - omni (3 seats): Gemma 4 E4B, MiniCPM-o 4.5, MedGemma 2 E4B (decision 8).
- Test file: `scripts/s25/__tests__/verified-candidates.test.ts`; `src/utils/__tests__/libraryCatalog.test.ts`.
- Check: as step 18, with a limit of 5,900,000,000 bytes per chat file.
- Test device: none.

### Step 23 · Censored Large: device run and listing
- After: 9, 15, 22.
- Run and files: as step 19, class large.
- Test file: `scripts/s25/__tests__/catalog-evidence.test.ts`; `src/screens/Simple/__tests__/sizeCards.test.tsx`; `src/screens/Simple/__tests__/categoryCards.test.tsx`.
- Check: as step 19; censored Large lists 10 entries: 5 text, 2 image, 3 omni. An open omni seat follows decision 8.
- Test device: Pixel 10 and Samsung tablet SM-X940.

### Step 24 · "Tested on" line in model details
- After: 15.
- Files:
  - `src/screens/Simple/ModelLibrary.tsx` (`Details`, lines 407-447);
  - `src/utils/libraryCatalog.ts` (carry `testedOn`);
  - `src/locales/en.json` (`models.tested.line`: "Tested on {{device}} · {{date}} · {{speed}} tokens/s").
- Test file: new `src/screens/Simple/__tests__/testedLine.test.tsx`; `scripts/s25/__tests__/model-claims.test.ts`.
- Check: `yarn jest src/screens/Simple/__tests__/testedLine.test.tsx scripts/s25/__tests__/model-claims.test.ts`. It passes when a catalog row with records shows 1 line per device with a pass and no "Not verified with Mimir" text, and a file outside the catalog keeps that text.
- Test device: none.

### Step 25 · Close phase 1
- After: 17, 19, 21, 23, 24.
- Files:
  - `src/utils/__tests__/libraryCatalog.test.ts` (the real catalog: 60 entries, 10 per card, `spreadOf` equals the approved totals, `seatGaps` empty);
  - `src/screens/Simple/__tests__/sizeCards.test.tsx` and `categoryCards.test.tsx` ("60 of 60", "30 models" 2 times);
  - `docs/device-gates.md` (final wording).
- Test file: `src/utils/__tests__/libraryCatalog.test.ts`.
- Check: `yarn jest src/utils/__tests__/libraryCatalog.test.ts src/screens/Simple/__tests__/sizeCards.test.tsx src/screens/Simple/__tests__/categoryCards.test.tsx scripts/s25/__tests__/catalog-evidence.test.ts`. The totals are 14, 9, 2, 5 and 19, 9, 0, 2, or the changed totals that a pull request of step 21 or 23 named for review point 1.
- Test device: none.

## Side by side

- Lane 1: steps 1, 2, 3, 10, 11, 12, 13.
- Lane 2: steps 4, 5, 6, 7, 8, 9, 16, 17, 18, 20, 22.
- After the 2 lanes: 14, 15, then 19, 21, 23 (1 run per device at a time), then 24 and 25.

## Found while reading, not in these steps

Each needs its own ticket.

1. The start screen's 3 starter picks (`RECOMMENDED_DEFAULT_MODELS`, `src/utils/recommendedModels.ts` line 73) include 2 files outside the 60, so this plan gives them no device test.
2. 2 entries that share 1 projector file download it 2 times: the store names a projector after the chat repo.
3. `sampler` is stored and used by the device test; the chat does not apply it yet.
4. A phone below the app's high-end mark shows the existing multimodal warning when it loads a model with a projector (`checkMemoryAndConfirm`, `src/store/ModelStore.ts` line 2924).
5. The long-answer list (`docs/verified-models.md`) still names 1 phone model in `scripts/s25/build-verified-list.ts` line 14. After step 1 no run can add to it.
6. The monthly catalog refresh is not planned here.
