# QA Catalog

## Features

- F-1: Engineering health (CI speed, test coverage, and reliability across non-chat utilities and persistence)

## Stories

- S-1 (F-1, Occasional): Pre-push covering check runs cleanly on Windows and POSIX. Acceptance criteria: `scripts/check-push.js` resolves `npx`/`yarn` shims on Windows and surfaces spawn errors.
- S-2 (F-1, Common): JS-only CI skips unused native llama.rn downloads. Acceptance criteria: `.github/workflows/ci.yml` sets `RNLLAMA_SKIP_POSTINSTALL=1`, `scripts/postinstall.sh` skips OpenCL clone under it, and Android build/release workflows keep prebuilt JNI downloads.
- S-3 (F-1, Occasional): Hexagon DSP detection identifies supported Snapdragon chipsets. Acceptance criteria: `hasSupportedHexagon(chipset)` forwards `chipset` to `getHexagonInfo(chipset)` and all helpers are unit-tested.
- S-4 (F-1, Common): Color utilities convert hex and rgb inputs without `NaN` or inverted contrast. Acceptance criteria: `hexToRGBA`, `withOpacity`, `isLightColor`, `getContrastColor`, and `createStateLayer` handle 3-digit/6-digit/8-digit hex, `rgb()`, `rgba()`, and invalid strings cleanly.
- S-5 (F-1, Occasional): Legacy Pal records migrate cleanly and map back to UI templates. Acceptance criteria: `migrateLegacyPalToNew`, `detectLegacyPalType`, `getLegacyPalTypeForUI`, `getSchemaForLegacyType`, and `getDefaultTemplateForPalType` are 100% unit-tested.
- S-6 (F-1, Common): PalRepository persists, queries, migrates, and updates Pal records reliably. Acceptance criteria: `PalRepository` migration, CRUD, filtering, reset, and completion settings helpers have >=95% test coverage.
- S-7 (F-1, Occasional): DeepLinkService and DeepLinkStore handle iOS deep links and pending requests safely. Acceptance criteria: platform gating, subscription deduplication, listener error isolation, initial URL parsing, and store actions have >=95% test coverage.
- S-8 (F-1, Common): Non-chat WatermelonDB models parse, migrate, and guard persisted JSON safely. Acceptance criteria: `CachedPal`, `CompletionSetting`, `GlobalSetting`, `SyncStatus`, `UserLibrary`, and `LocalPal` have >=95% test coverage.
- S-9 (F-1, Common): Android/iOS device selection, legacy storage permissions, and safe alert utilities handle every platform branch reliably. Acceptance criteria: `deviceSelection.ts`, `androidPermission.ts`, and `safeAlert.ts` have >=95% test coverage.
- S-10 (F-1, Common): `SettingsScreen.test.tsx` manages fake timers cleanly per test without leaking timer warnings or unwrapped `act(...)` errors. Acceptance criteria: 0 fake-timer mismatch warnings and all tests pass.
- S-11 (F-1, Common): E2E script unit tests pass cross-platform and run automatically in CI. Acceptance criteria: `yarn test:run-e2e` and `yarn test:analyze-tts-audio` pass on Windows and POSIX and are wired into `.github/workflows/ci.yml`.
- S-12 (F-1, Common): Static-audit Jest suites normalize `path.relative(...)` separators so `npm run check:push` and local unit tests pass on both POSIX and Windows. Acceptance criteria: `useNavigationBarAppearance.test.ts`, `phononSupportedWriter.test.ts`, and `ggml-vendor-names.test.js` pass on Windows and POSIX.
- S-13 (F-1, Common): `WhisperAsrEngine` handles concurrent tier switches, delete-while-loading, and overlapping transcriptions without native use-after-free or dropped cancel handles. Acceptance criteria: all 3 lifecycle races are guarded and covered by regression tests.
- S-14 (F-1, Occasional): `GenerationSlot.acquire` always releases its turn promise even when `beforeGrant` or `grantEngine` throws synchronously. Acceptance criteria: subsequent `acquire()` calls never deadlock after a synchronous throw.
- S-15 (F-1, Common): Agent forced-final turns clear `tool_choice` alongside `tools`, and `agentStateReducer` preserves identity on anonymous tool-call deltas while merging multi-tool names. Acceptance criteria: forced-final `turnParams.tool_choice` is `undefined`, anonymous deltas return the same state reference, and newly named tools merge cleanly.
- S-16 (F-1, Common): Document chunking handles non-finite options safely and never splits UTF-16 surrogate pairs in long astral-plane tokens. Acceptance criteria: `chunkPage` falls back to defaults on `NaN`/`Infinity`, and `tokenizeWithSpans` preserves surrogate pairs.
- S-17 (F-1, Occasional): System TTS voice discovery numbers voices starting at `Voice 1` even when `name` falls back to `identifier` and handles omitted `language` without crashing. Acceptance criteria: `getSystemVoices` passes both fallback regression tests.
- S-18 (F-1, Occasional): Render-perf CI gate fails on duplicate scenario names in both bootstrap and compared PR runs. Acceptance criteria: `evaluate` in `scripts/perf-gate.js` reports `duplicate-name` and `failed: true` for duplicate `currentEntries` when `bootstrap` is `false`.
- S-19 (F-1, Rare): App-icon generator terminates preview path resolution cleanly even when no ancestor directory exists (such as an unmounted Windows drive). Acceptance criteria: `realPath` breaks at filesystem root (`parent === existing`) instead of looping infinitely.
- S-20 (F-1, Occasional): Rotating the local API key while the local API server is starting keeps the rotated key active once listening begins. Acceptance criteria: `start()` never overwrites a concurrent `rotateApiKey()` key across `readApiKey()` or `readLanAddress()` awaits.
- S-21 (F-1, Common): Remote SSE streaming handles mid-chunk aborts, unexpected native `xhr.onabort`, and non-2xx error bodies cleanly without leaked timers, hung promises, or error chunks delivered as events. Acceptance criteria: `eventStream.ts` and `openai.ts` pass all 3 regression tests.
- S-23 (F-1, Common): `StreamingHandle.finalize` is idempotent, ignores subsequent `appendText`, and never invokes native `stream.finalize()` after a concurrent `cancel()`, while `cancel()` still stops playback after `finalize()` starts. Acceptance criteria: `streamingHandle.test.ts` passes all 4 regression tests.
- S-24 (F-1, Common): `isLocalHost` recognizes only `localhost`, valid RFC-1918/loopback IPv4 addresses, and IPv6 loopback `::1` so plaintext-HTTP warnings are never suppressed for public hostnames starting with private IP prefixes. Acceptance criteria: `src/utils/__tests__/network.test.ts` passes all IPv4, IPv6 loopback, and prefix-spoof domain checks.
- S-25 (F-1, Common): `seedServerType` seeds `OpenAI` only for exact `api.openai.com` or its subdomains (`*.api.openai.com`), case-insensitively, so look-alike suffix hostnames like `notapi.openai.com` stay `unknown`. Acceptance criteria: `src/utils/__tests__/serverTypes.test.ts` covers `toServerType`, `SERVER_TYPE_DROPDOWN_OPTIONS`, and `seedServerType` host boundaries.
- S-26 (F-1, Common): Phonon `parseManifest` preserves tab delimiters on non-blank lines and accepts only unsigned base-10 safe-integer byte sizes and untrimmed-free paths/hashes. Acceptance criteria: `src/services/tts/engines/phonon/__tests__/manifest.test.ts` rejects extra tab columns, padded fields, empty/hex/scientific/unsafe sizes, and still passes the pinned manifest fixture.
- S-28 (F-1, Common): `android-build-workers.test.js` isolates ambient host worker env vars when testing `run-release-container.sh` defaults, and `.gitattributes` enforces LF line endings for `*.sh` scripts across platforms. Acceptance criteria: `scripts/__tests__/android-build-workers.test.js` passes even when runner env vars such as `GRADLE_MAX_WORKERS=10` and `RELEASE_CONTAINER_MAX_CPUS=10` are exported.
- S-29 (F-1, Common): `formatBytes` and `formatNumber` in `src/utils/formatters.ts` format byte counts and scaled numbers safely without `undefined` units, `NaN` suffixes, or stripped integer zeros. Acceptance criteria: `src/utils/__tests__/formatters.test.ts` covers sub-byte, negative, non-finite, huge, and `fractionDigits=0` inputs.
- S-30 (F-1, Common): Store numeric and boolean setters (`SearchProviderStore.setResultCount`, `SearchProviderStore.setConsent`, `ASRStore.acceptCaptureMemory`, `ASRStore.pushInputLevel`) reject non-finite or invalid runtime values instead of persisting corrupted state. Acceptance criteria: `SearchProviderStore.test.ts` and `ASRStore.test.ts` pass regression tests for `NaN`, `Infinity`, `-Infinity`, negative memory budgets, and non-boolean consent.
- S-31 (F-1, Common): Android debug/release workflows and `run-release-container.sh` honor host runner parallelism settings while retaining safe default CPU/worker fallbacks and memory/PID safeguards. Acceptance criteria: `scripts/__tests__/android-build-workers.test.js` verifies workflows use shell fallback defaults instead of static job-level overrides, `--cpus 10` succeeds when uncapped, explicit `RELEASE_CONTAINER_MAX_CPUS` still enforces its cap, and `--memory 8g` / `--pids-limit 1024` stay active.
- S-32 (F-1, Common): Search HTTP body reads enforce timeouts and caller aborts, `readWithDefaultReader` preserves `%XX` URL escapes without double-encoding, `searchBudget` guards non-finite budgets, and `WebSearchEngine` isolates independent caller abort signals on shared in-flight queries. Acceptance criteria: `http.test.ts`, `index.test.ts`, `searchBudget.test.ts`, and `WebSearchEngine.test.ts` pass all 6 new regression cases.
- S-33 (F-1, Common): Brave, Tavily, Exa, You, and Parallel search provider adapters validate response envelopes and result item shapes without crashing with raw `TypeError` on malformed payloads. Acceptance criteria: all 5 provider test suites reject malformed Brave envelopes and safely handle `null` items, non-array snippet lists, and non-string fields.
- S-34 (F-1, Common): Remote API wire parsing in `src/api/` accepts spec-valid `data:` SSE lines without spaces, rejects non-object JSON payloads, prioritizes caller aborts over timeouts, detects `Server` headers case-insensitively, and guards malformed `/v1/models` and streaming chunk shapes. Acceptance criteria: all 6 `src/api/` test suites pass the 9 new regression checks.
- S-35 (F-1, Common): Local API responses never leak raw `<think>` blocks into `message.content`, `LocalApiServerStore` rejects late events on failed listeners and stale Keychain writes/reads, `ServerStore` preserves `error` and `isLoading` across concurrent fetches, and `RouterStore` closes stale stream handles and isolates rapid foreground reads. Acceptance criteria: `wire.test.ts`, `LocalApiServerStore.test.ts`, `ServerStore.test.ts`, and `RouterStore.bounds.test.ts` pass all 7 new regression checks.
- S-36 (F-1, Common): `LocalEmbedder` releases superseded native contexts on concurrent `release()` or overlapping `load()`, reloads when `candidateId` changes for the same model path, and L2-normalizes extreme-magnitude vectors without overflow/underflow. Acceptance criteria: `src/services/rag/__tests__/embed.test.ts` passes all 4 new regression checks.
- S-37 (F-1, Common): Backup bundle parsing/merging rejects non-finite timestamps and tracks `activePalId`-only updates, Pal import coerces non-object `parameters` and strips case-insensitive base64 data-URI headers, and Pal/session export derives thumbnail extensions from basenames only and guards malformed stored JSON. Acceptance criteria: `backupBundle.test.ts`, `importUtils.test.ts`, and `exportUtils.test.ts` pass all 6 new regression checks.
- S-38 (F-1, Common): Voice cascade `prepare()`/`release()` and interruptible idle wait prevent leaked native runtimes and hung turns, `TTSStore` re-checks state after `stop()` before releasing, `TTSRuntime.invalidate()` covers in-flight `loadInto()`, and TTS/Whisper model downloads keep progress in `[0, 1]` when RNFS reports `contentLength === -1`. Acceptance criteria: all 7 voice/TTS/ASR test suites pass the 11 new regression checks.
- S-39 (F-1, Common): `VoiceModeController` cancels stale async entry flows on screen blur, dispose, or exit instead of opening the mic or showing sheets off-screen, and `useVoiceCapture` recovers cleanly with teardown when `captureMemoryFit()` rejects or `AudioRecord.start()` throws. Acceptance criteria: `useVoiceMode.test.ts` and `useVoiceCapture.test.ts` pass all 5 new regression checks.

## Tasks and Bugs

- B-1 (S-1, P3, blocks QA-1): `scripts/check-push.js` fails on Windows with `ENOENT` when spawning `npx`/`yarn` (#152, fixed in PR #154).
- T-1 (S-2): Skip `llama.rn` native binary downloads in JS-only CI workflow (#142, completed in PR #155).
- B-2 (S-3, P3, blocks QA-3): `hasSupportedHexagon()` ignores chipset and always returns `false` in `src/utils/hexagonDetection.ts:120-122` (#156, fixed in PR #157).
- B-3 (S-4, P2, blocks QA-4): `src/utils/colorUtils.ts` misclassifies `rgb(0, 0, 0)` and `#fff` and returns `NaN` RGBA strings for `rgb()` and 3-digit hex (#159, fixed in PR #160).
- T-2 (S-5): Add unit tests for `src/utils/pal-migration.ts` and `src/types/pal.ts` legacy schema helpers (#161, completed in PR #162).
- T-3 (S-6): Expand `src/repositories/__tests__/PalRepository.test.ts` across migration, CRUD, queries, reset, and completion settings (#163, completed in PR #164).
- T-4 (S-7): Add unit tests for `src/services/DeepLinkService.ts` and `src/store/DeepLinkStore.ts` (#166, completed in PR #167).
- T-5 (S-8): Add unit tests for 5 untested non-chat WatermelonDB models and `LocalPal` gaps (#168, completed in PR #169).
- T-6 (S-9): Cover remaining `deviceSelection.ts`, `androidPermission.ts`, and `safeAlert.ts` paths (#170, completed in PR #171).
- T-7 (S-10): Fix fake-timer lifecycle hygiene in `SettingsScreen.test.tsx` (#172, completed in PR #174).
- T-8 (S-11): Fix Windows path/stub portability in `e2e/scripts/__tests__/run-e2e.test.ts` and wire e2e script unit tests into `.github/workflows/ci.yml` (#175, completed in PR #176).
- B-4 (S-12, P2, blocks QA-12): Unnormalized `path.relative(...)` separators break `useNavigationBarAppearance.test.ts`, `phononSupportedWriter.test.ts`, and `ggml-vendor-names.test.js` on Windows (#179, fixed in PR #180).
- B-5 (S-13, P1, blocks QA-13): `WhisperAsrEngine` in `src/services/asr/engines/whisper/index.ts` races on tier switch, delete-while-loading, and overlapping `transcribe()` cancel reset (#177, fixed in PR #182).
- B-6 (S-14, P2, blocks QA-14): `GenerationSlot.acquire` in `src/store/generationLease.ts:65-81` deadlocks future acquirers when `beforeGrant` or `grantEngine` throws synchronously (#183, fixed in PR #184).
- B-7 (S-15, P2, blocks QA-15): `AgentRunner` leaves `tool_choice` set on forced-final turns without `tools`, and `agentStateReducer` churns references on anonymous deltas and drops 2nd tool names (#185, fixed in PR #186).
- B-8 (S-16, P2, blocks QA-16): `chunkPage` crashes/truncates on non-finite options and `tokenizeWithSpans` splits astral UTF-16 surrogate pairs in `src/services/rag/chunk.ts:49-56,108-116` (#189, fixed in PR #190).
- B-9 (S-17, P2, blocks QA-17): `src/services/tts/engines/system/voices.ts:25,46` renders `Voice 0` when `name` is omitted and crashes with `TypeError` when `language` is undefined (#193, fixed in PR #194).
- B-10 (S-18, P2, blocks QA-18): `scripts/perf-gate.js:213-222` skips duplicate scenario name detection on compared (`bootstrap: false`) PR runs (#197, fixed in PR #198).
- B-11 (S-19, P3, blocks QA-19): `realPath` in `scripts/generate-app-icons.js:656-666` loops forever when no ancestor directory exists on Windows (#199, fixed in PR #200).
- B-12 (S-20, P2, blocks QA-20): `LocalApiServerStore.start()` in `src/store/LocalApiServerStore.ts:209-215,249-291` overwrites a concurrent `rotateApiKey()` update with the stale key read before awaiting (#201, fixed in PR #202).
- B-13 (S-21, P2, blocks QA-21): `src/api/eventStream.ts:85-111` clears `connectTimer` and emits progress chunks on non-2xx responses, while `src/api/openai.ts:544-577,744-755` leaks a 60 s idle timer on mid-chunk abort and hangs on unexpected `xhr.onabort`.
- B-15 (S-23, P2, blocks QA-23): `createEngineStreamingHandle` in `src/services/tts/streamingHandle.ts:86-112` invokes `stream.finalize()` repeatedly, forwards `appendText()` after `finalize()`, and calls `stream.finalize()` after a concurrent `cancel()` (#213, fixed in PR #214).
- B-16 (S-24, P2, blocks QA-24): `isLocalHost` in `src/utils/network.ts:22-35` uses prefix matching (`10.`, `127.`, `192.168.`, `172.16-31.`) so public domains like `http://10.example.com` are treated as local/LAN and IPv6 loopback `http://[::1]:8080` is rejected (#207, fixed in PR #215).
- B-17 (S-25, P3, blocks QA-25): `seedServerType` in `src/utils/serverTypes.ts:56` matches `.endsWith('api.openai.com')` without a label boundary or lowercasing, misclassifying hosts like `notapi.openai.com` as `OpenAI` (#208, fixed in PR #216).
- B-18 (S-26, P2, blocks QA-26): `parseManifest` in `src/services/tts/engines/phonon/manifest.ts:13-27` strips leading/trailing tabs via `raw.trim()` before splitting and uses `Number(sizeStr)`, accepting extra tab columns, padded fields, and empty/hex/scientific/non-safe-integer sizes (#209).
- B-20 (S-28, P0, blocks QA-28): `scripts/__tests__/android-build-workers.test.js:69-88` forwards ambient `process.env` worker/container overrides into `run-release-container.sh` default tests, breaking CI whenever runners export host worker env vars, and missing `.gitattributes` `*.sh text eol=lf` breaks Windows checkouts (#220).
- B-21 (S-29, P2, blocks QA-29): `formatBytes` in `src/utils/formatters.ts:16-41` renders `undefined` units for sub-byte, non-finite, or huge byte counts, and `formatNumber` in `src/utils/formatters.ts:43-69` returns `NaNb`/`Infinityb` and strips trailing integer zeros when `fractionDigits` is `0` (#212; UI sibling in `UsageStats.tsx` tracked in #222).
- B-22 (S-30, P2, blocks QA-30): `SearchProviderStore.setResultCount` in `src/store/SearchProviderStore.ts:136-144` persists `NaN` on non-finite input, `setConsent` accepts non-boolean truthy values, and sibling setters `ASRStore.acceptCaptureMemory` and `ASRStore.pushInputLevel` in `src/store/ASRStore.ts:139-141,396-402` store non-finite or negative values (#211).
- B-23 (S-31, P2, blocks QA-31): `.github/workflows/android-build.yml:34-36` and `.github/workflows/release.yml:45-47` hardcode job-level NDK/CMake worker env vars that overwrite host runner parallelism, and `scripts/ci/run-release-container.sh:7,45-60` rejects `--cpus 10` when no cap is set and ignores explicit `CMAKE_BUILD_PARALLEL_LEVEL` (#218).
- B-24 (S-32, P1, blocks QA-32): `withTimeout` in `src/services/search/providers/http.ts` clears timer/abort before `res.text()`, `readWithDefaultReader` double-encodes `%XX` URLs, `searchBudget` emits `'…'` or skips caps on `NaN`/`Infinity`, and `WebSearchEngine` shares Caller A's abort signal with Caller B (#226, fixed in PR #227).
- B-25 (S-33, P2, blocks QA-33): Brave, Tavily, Exa, You, and Parallel search providers in `src/services/search/providers/{brave,tavily,exa,you,parallel}.ts` crash with raw `TypeError` or emit non-string fields on malformed envelopes, `null` array items, or non-array snippet/highlight/excerpt fields (#228, fixed in PR #229).
- B-26 (S-34, P2, blocks QA-34): `src/api/{sseParser,http,openai}.ts`, `src/api/llamaServer/routerWire.ts`, and `src/api/servers/detect.ts` drop spaceless `data:` SSE lines, return non-object SSE primitives, misclassify caller aborts as timeouts, accept array router statuses/progress and non-finite exit codes, miss mixed-case `Server` headers, and throw `TypeError` on malformed `/v1/models` or `choices: [null]` SSE chunks (#230, fixed in PR #231).
- B-27 (S-35, P1, blocks QA-35): `toCompletion` in `src/services/localApiServer/wire.ts:291` leaks raw `<think>` text when `content` is omitted, `LocalApiServerStore` in `src/store/LocalApiServerStore.ts` accepts late events on failed listeners and stale Keychain continuations, `ServerStore.fetchModelsForServer` overwrites `error` on overtaken failures and clears `isLoading` early, and `RouterStore` leaves stale stream handles open and mixes rapid foreground read counts (#232, fixed in PR #233).
- B-28 (S-36, P1, blocks QA-36): `LocalEmbedder` in `src/services/rag/embed.ts:78-93,134-199` leaks native embedding contexts (140–240 MB) when `release()` or another `load()` races `initContext()`, ignores `candidateId` changes on cache hits, and overflows `normalizeVector` on large/tiny finite magnitudes (#236, fixed in PR #237).
- B-29 (S-37, P2, blocks QA-37): `backupBundle.ts` accepts non-finite `createdAt` and drops `activePalId`-only session updates, `importUtils.ts` keeps array `parameters` and fails on uppercase `data:image/PNG;base64,`, and `exportUtils.ts` leaks local directory paths for extensionless thumbnails and crashes on malformed stored JSON (#238, fixed in PR #239).
- B-30 (S-38, P1, blocks QA-38): `CascadeVoiceEngine` leaks Whisper/TTS runtimes on concurrent `release()` or failed `preload()` and hangs on `interrupt()` when TTS stays non-idle, `TTSStore` releases after toggling back on or foregrounding, `TTSRuntime.invalidate()` drops mid-load invalidations, and Kokoro/Kitten/Supertonic/Whisper emit negative progress for `contentLength === -1` (#240, fixed in PR #241).
- B-31 (S-39, P1, blocks QA-39): `VoiceModeController` in `src/hooks/useVoiceMode.ts:160-311` lacks an entry token and focus/open/dispose re-checks across `await` boundaries, and `useVoiceCapture` in `src/hooks/useVoiceCapture.ts:206-295` leaves `captureState` wedged in `'requesting_perm'` with a leaked listener if `captureMemoryFit()` rejects or `AudioRecord.start()` throws (#242).

## Test Cases

- QA-1 (S-1, bug regression): `scripts/__tests__/check-push.test.js` — `spawnSpec` wraps `npx`/`yarn` via `ComSpec /d /s /c` on `win32`, leaves POSIX unchanged, and `runCommand` logs spawn errors.
- QA-2 (S-2, non-functional): `scripts/__tests__/ci-workflow.test.js` — `ci.yml` sets `RNLLAMA_SKIP_POSTINSTALL=1`, `postinstall.sh` skips OpenCL clone when set, and native Android workflows omit it.
- QA-3 (S-3, bug regression): `src/utils/__tests__/hexagonDetection.test.ts` — `hasSupportedHexagon('SM8750')` returns `true` when `HTP0` is present and all Hexagon version/SoC helpers match expected values.
- QA-4 (S-4, bug regression): `src/utils/__tests__/colorUtils.test.ts` — `hexToRGBA`, `withOpacity`, `isLightColor`, `getContrastColor`, and `createStateLayer` pass across 3/6/8-digit hex, `rgb()`, `rgba()`, and malformed inputs.
- QA-5 (S-5, regression): `src/utils/__tests__/pal-migration.test.ts` — covers legacy roleplay, assistant, video, and fallback Pal migration plus `detectLegacyPalType`, `getLegacyPalTypeForUI`, `getSchemaForLegacyType`, and `getDefaultTemplateForPalType`.
- QA-6 (S-6, regression): `src/repositories/__tests__/PalRepository.test.ts` — covers JSON/AsyncStorage migration, CRUD, query filters, migration reset, and per-Pal completion settings.
- QA-7 (S-7, regression): `src/services/__tests__/DeepLinkService.test.ts` and `src/store/__tests__/DeepLinkStore.test.ts` — cover platform gating, subscription deduplication, initial URL parsing, listener error isolation, and MobX deep-link actions.
- QA-8 (S-8, regression): `src/database/models/__tests__/nonChatModels.test.ts` and `src/database/models/__tests__/LocalPal.test.ts` — cover JSON getters, malformed fallbacks, settings migrations, staleness/status helpers, and circular stringify guards.
- QA-9 (S-9, regression): `src/utils/__tests__/deviceSelection.test.ts`, `src/utils/__tests__/androidPermission.test.ts`, and `src/utils/__tests__/safeAlert.test.ts` — cover quantization detection/OpenCL validation, default configs, Hexagon/GPU availability, legacy storage permission prompts, and iOS/Android alert deferral.
- QA-10 (S-10, non-functional): `src/screens/SettingsScreen/__tests__/SettingsScreen.test.tsx` — runs cleanly with 0 fake-timer mismatch warnings and wrapped `act(...)` timer teardown.
- QA-11 (S-11, bug regression + non-functional): `e2e/scripts/__tests__/run-e2e.test.ts`, `e2e/scripts/__tests__/analyze-tts-audio.test.ts`, and `scripts/__tests__/ci-workflow.test.js` — all 19 + 13 e2e script tests pass cross-platform and `.github/workflows/ci.yml` executes both suites.
- QA-12 (S-12, bug regression): `src/hooks/__tests__/useNavigationBarAppearance.test.ts`, `src/store/__tests__/phononSupportedWriter.test.ts`, and `scripts/__tests__/ggml-vendor-names.test.js` — normalize relative paths to POSIX `/` before comparing against POSIX path lists/sets.
- QA-13 (S-13, bug regression): `src/services/asr/engines/whisper/__tests__/whisperAsrEngine.test.ts` — verifies in-flight decode drain on tier switch, pending-load release on `deleteModel`, and guarded `stopTranscription` reset on overlapping decodes.
- QA-14 (S-14, bug regression): `src/store/__tests__/generationLease.test.ts` — verifies subsequent `acquire()` calls settle after synchronous throws in `beforeGrant` and `grantEngine`.
- QA-15 (S-15, bug regression): `src/services/agent/__tests__/AgentRunner.test.ts` and `src/services/agent/__tests__/agentStateReducer.test.ts` — verify `tool_choice: undefined` on forced-final turns, reference equality after `marker_seen`, and multi-tool name merging.
- QA-16 (S-16, bug regression): `src/services/rag/__tests__/chunk.test.ts` — verifies non-finite `targetTokens`/`overlapTokens` fallback and surrogate-pair preservation on astral-plane tokens.
- QA-17 (S-17, bug regression): `src/services/tts/engines/system/__tests__/voices.test.ts` — verifies `Voice 1` numbering on `identifier` fallback and crash-free formatting when `language` is undefined.
- QA-18 (S-18, bug regression): `scripts/__tests__/perf-gate.test.js` — verifies `evaluate` fails with `duplicate-name` on compared runs (`bootstrap: false`) when `currentEntries` has duplicate scenario names.
- QA-19 (S-19, bug regression): `scripts/__tests__/generate-app-icons.test.js` — verifies `generate({root, previewDir})` terminates without looping when `fs.existsSync` returns `false` up to the filesystem root.
- QA-20 (S-20, bug regression): `src/store/__tests__/LocalApiServerStore.test.ts` — verifies keys rotated while `readApiKey()` or `getWifiIPv4()` is pending in `start()` remain enforced (HTTP 200) and displayed as `revealedApiKey`.
- QA-21 (S-21, bug regression): `src/api/__tests__/eventStream.test.ts` and `src/api/__tests__/openai.test.ts` — verify non-2xx progress chunk suppression + armed `connectTimeout`, mid-chunk abort cleanup with 0 leaked timers, and unexpected `xhr.onabort` rejection.
- QA-23 (S-23, bug regression): `src/services/tts/__tests__/streamingHandle.test.ts` — verifies idempotent `finalize()`, post-`finalize()` `appendText()` drop, post-`await ready` `dead` guard after concurrent `cancel()`, and active `cancel()` during `finalize()`.
- QA-24 (S-24, bug regression): `src/utils/__tests__/network.test.ts` — verifies `isLocalHost` accepts `localhost`, valid RFC-1918/loopback IPv4, and IPv6 loopback while rejecting prefix-spoofed public domains and invalid IPv4 octets.
- QA-25 (S-25, bug regression): `src/utils/__tests__/serverTypes.test.ts` — verifies `seedServerType` matches only exact `api.openai.com` and `.api.openai.com` subdomains case-insensitively and covers `toServerType` and `SERVER_TYPE_DROPDOWN_OPTIONS`.
- QA-26 (S-26, bug regression): `src/services/tts/engines/phonon/__tests__/manifest.test.ts` — verifies `parseManifest` rejects leading/trailing tabs, padded paths/hashes, and empty/whitespace/hex/scientific/signed/unsafe sizes while passing the pinned CoreML manifest fixture.
- QA-28 (S-28, bug regression): `scripts/__tests__/android-build-workers.test.js` — verifies `run-release-container.sh` default and over-cap checks pass when ambient host worker env vars (`GRADLE_MAX_WORKERS=10`, `ANDROID_NDK_MAX_JOBS=10`, `RELEASE_CONTAINER_MAX_CPUS=10`, etc.) are set, and `.gitattributes` pins `*.sh` to LF.
- QA-29 (S-29, bug regression): `src/utils/__tests__/formatters.test.ts` — verifies `formatBytes` and `formatNumber` handle sub-byte, negative, non-finite, huge, and `fractionDigits=0` values cleanly.
- QA-30 (S-30, bug regression): `src/store/__tests__/SearchProviderStore.test.ts` and `src/store/__tests__/ASRStore.test.ts` — verify `setResultCount`, `setConsent`, `acceptCaptureMemory`, and `pushInputLevel` ignore non-finite, negative, or non-boolean runtime inputs.
- QA-31 (S-31, bug regression): `scripts/__tests__/android-build-workers.test.js` — verifies workflows preserve host NDK/CMake/Gradle parallelism via shell fallbacks and `run-release-container.sh` honors `--cpus 10` and host overrides while enforcing explicit caps and keeping memory/PID safeguards.
- QA-32 (S-32, bug regression): `src/services/search/providers/__tests__/http.test.ts`, `src/services/search/__tests__/index.test.ts`, `src/services/search/__tests__/searchBudget.test.ts`, and `src/services/talents/__tests__/WebSearchEngine.test.ts` — verify stalled/aborted body reads, percent-escape preservation, non-finite budget rejection, and independent caller abort isolation.
- QA-33 (S-33, bug regression): `src/services/search/providers/__tests__/{brave,tavily,exa,you,parallel}.test.ts` — verify Brave envelope validation and non-object/non-array/non-string payload guards across all 5 adapters.
- QA-34 (S-34, bug regression): `src/api/__tests__/{sseParser,http,fetchModelsWithHeaders,openai}.test.ts`, `src/api/llamaServer/__tests__/routerWire.test.ts`, and `src/api/servers/__tests__/detect.test.ts` — verify optional space after `data:`, object-only SSE parsing, abort-first precedence, router status/progress/exit-code guards, case-insensitive `Server` header detection, and malformed `/v1/models` / `choices: [null]` handling.
- QA-35 (S-35, bug regression): `src/services/localApiServer/__tests__/wire.test.ts`, `src/store/__tests__/LocalApiServerStore.test.ts`, `src/store/__tests__/ServerStore.test.ts`, and `src/store/__tests__/RouterStore.bounds.test.ts` — verify reasoning-only `toCompletion` output, failed-listener and `keyEpoch` guards, overtaken error and concurrent `isLoading` tracking, and stale router stream/foreground read isolation.
- QA-36 (S-36, bug regression): `src/services/rag/__tests__/embed.test.ts` — verifies `release()`-during-`load()`, overlapping `load()` calls, same-path `candidateId` change reload, and max-abs scaled `normalizeVector` on extreme and non-finite inputs.
- QA-37 (S-37, bug regression): `src/utils/__tests__/{backupBundle,importUtils,exportUtils}.test.ts` — verify finite `createdAt`, `activePalId`-only merge, plain-object `parameters`, case-insensitive base64 header stripping, basename-only thumbnail extension, and safe JSON fallback during export.
- QA-38 (S-38, bug regression): `cascadeEngine.test.ts`, `runtime.test.ts`, `TTSStore.test.ts`, `KokoroEngine.test.ts`, `KittenEngine.test.ts`, `SupertonicEngine.test.ts`, and `whisperAsrEngine.test.ts` — verify `prepareEpoch`, interruptible idle wait, post-`stop()` release guards, in-flight `invalidate()`, and non-negative `contentLength === -1` download progress.
- QA-39 (S-39, bug regression): `src/hooks/__tests__/useVoiceMode.test.ts` and `src/hooks/__tests__/useVoiceCapture.test.ts` — verify blur/dispose cancellation across async setup/voice-file/memory checks and recovery plus listener cleanup on `captureMemoryFit()` rejection or `AudioRecord.start()` throw.

## Runs

### Run 2026-12-16-21-20-6931

| Case | Before | After | Work item |
|---|---|---|---|
| QA-1 | fail | pass | #152 / PR #154 |
| QA-2 | fail (expected) | pass | #142 / PR #155 |
| QA-3 | fail | pass | #156 / PR #157 |
| QA-4 | fail | pass | #159 / PR #160 |
| QA-5 | untested (0%) | pass | #161 / PR #162 |
| QA-6 | partial (22.6%) | pass | #163 / PR #164 |
| QA-7 | partial (30.4% / 33.3%) | pass | #166 / PR #167 |
| QA-8 | untested (0%) / partial (69.1%) | pass | #168 / PR #169 |
| QA-9 | partial (60.6% / 40.9% / 60.0%) | pass | #170 / PR #171 |
| QA-10 | 45 timer warnings / 695 act errors | pass | #172 / PR #174 |
| QA-11 | 5/19 failed on Windows / unexecuted in CI | pass | #175 / PR #176 |
| QA-12 | 3/3 suites failed on Windows (`\` vs `/`) | pass | #179 / PR #180 |
| QA-13 | 3/30 failed (tier-switch, delete-load, cancel races) | pass | #177 / PR #182 |
| QA-14 | 2/12 failed (sync throw deadlock in `acquire`) | pass | #183 / PR #184 |
| QA-15 | 3/87 failed (`tool_choice` leak + reducer churn/drop) | pass | #185 / PR #186 |
| QA-16 | 2/8 failed (`NaN` crash + surrogate split) | pass | #189 / PR #190 |
| QA-17 | 2/11 failed (`Voice 0` + undefined `language` crash) | pass | #193 / PR #194 |
| QA-18 | 1/32 failed (`bootstrap: false` duplicate-name skipped) | pass | #197 / PR #198 |
| QA-19 | 1/136 failed (`realPath` infinite loop on missing root) | pass | #199 / PR #200 |
| QA-20 | 2/70 failed (rotated key overwritten -> 401 during `start`) | pass | #201 / PR #202 |
| QA-21 | 3/97 failed (mid-chunk abort timer leak, `onAbort` hang, non-2xx progress) | pass | SSE `eventStream` + `openai` reliability fixes |

### Run 2026-12-17-01-09-dfff

| Case | Before | After | Work item |
|---|---|---|---|
| QA-23 | 3/8 failed (duplicate finalize, post-finalize append, finalize after cancel) | pass | #213 / PR #214 |
| QA-24 | 7/30 failed (prefix-spoof domains accepted, IPv6 loopback rejected) | pass | #207 / PR #215 |
| QA-25 | 3/26 failed (suffix-spoofed hosts misclassified as OpenAI) | pass | #208 / PR #216 |
| QA-26 | 12/27 failed (extra tab columns, padded fields, non-decimal sizes accepted) | pass | #209 |

### Run 2026-12-17-03-49-8799

| Case | Before | After | Work item |
|---|---|---|---|
| QA-28 | 1/4 failed (host worker env vars broke default assertions; CRLF on Windows) | pass | #220 / PR #221 |
| QA-29 | 5/15 failed (`undefined` units in `formatBytes`, `NaNb` and `10k->1k` in `formatNumber`) | pass | #212 / PR #223 |
| QA-30 | 4/92 failed (`NaN` persisted in `setResultCount`, non-boolean `setConsent`, non-finite/negative values in `ASRStore`) | pass | #211 / PR #224 |
| QA-31 | 2/6 failed (workflow static env vars overrode host parallelism; `--cpus 10` rejected without cap) | pass | #218 / PR #225 |
| QA-32 | 6/115 failed (stalled/aborted body hangs, `%2B->%252B`, `NaN` ellipsis/cap bypass, shared abort interference) | pass | #226 / PR #227 |
| QA-33 | 7/43 failed (malformed Brave envelope, `null` items, non-array highlights/excerpts/snippets, non-string fields) | pass | #228 / PR #229 |
| QA-34 | 9/183 failed (spaceless `data:`, primitive SSE, abort-vs-timeout race, array status/progress & `NaN` exit code, mixed-case `Server`, malformed `/v1/models` & `choices:[null]`) | pass | #230 / PR #231 |
| QA-35 | 7/251 failed (raw `<think>` leak, failed-listener 200 & zombie running, Keychain races, overtaken `error` & early `isLoading=false`, stale router handle & foreground cycle race) | pass | #232 / PR #233 |
| QA-36 | 4/10 failed (native context leak on concurrent release/load, stale `candidateId` cache hit, `normalizeVector` overflow/underflow) | pass | #236 / PR #237 |
| QA-37 | 6/82 failed (non-finite `createdAt`, dropped `activePalId` merge, array `parameters`, uppercase base64 MIME, extensionless thumbnail path leak, unguarded export `JSON.parse`) | pass | #238 / PR #239 |
| QA-38 | 11/375 failed (cascade prepare/release/interrupt races, TTSStore post-stop release races, TTSRuntime mid-load invalidate, negative `contentLength === -1` progress) | pass | #240 / PR #241 |
| QA-39 | 4/176 failed (voice mode opened mic/sheet after blur during async entry; capture wedged in `requesting_perm` on memory probe or `AudioRecord.start` failure) | pass | #242 |
