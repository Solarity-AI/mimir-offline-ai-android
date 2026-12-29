# What is proven

Each claim of the [README](https://github.com/Solarity-AI/mimir-offline-ai-android#readme), the repository description and the [website](https://solarity-ai.github.io/mimir-offline-ai-android/), with its proof. The tests in a file like `broker.test.ts` run with the start command of the README, unless the row says `yarn test`. The tests with a name like `DownloadEngineTest` are Kotlin tests and run in the [Android build](https://github.com/Solarity-AI/mimir-offline-ai-android/actions/workflows/android-build.yml).

| Claim | Proof | State |
| --- | --- | --- |
| 1 command runs the unit tests behind the feature table on a fresh clone, without a phone | `./start.sh`: exit code 0, "OK: every feature test passed", 703 tests in 37 files, 0 failed (2026-12-22) | proven |
| The app picks the NPU, GPU or CPU and falls back when one fails | `broker.test.ts`: `walks every rung once down to CPU and quarantines each failed one` | proven |
| A setting that crashed a load is skipped at the next start | `broker.test.ts`: `skips the selection that crashed the last process, then says why`; `sentinel.test.ts`: `quarantines the backend a crashed load left behind and clears the file` | proven |
| The driver check runs in its own process, so its crash does not close the app | `ProbeClientTest`: `aProbeProcessThatDiesIsProbeCrashed` | proven |
| A stopped download continues where it stopped | `DownloadEngineTest`: `droppedBodyResumesWithRange` | proven |
| A download with the wrong SHA-256 is refused, and so is a file that is no GGUF model | `DownloadEngineTest`: `wrongHashFailsAndDeletesThePart`, `bodyShorterThanTheMagicIsNeverCommitted`; `ModelValidatorTest`: `aFileWithoutTheMagicIsNotAModel` | proven |
| Free storage is checked before a download, with 5% plus 500 MiB kept free | `DownloadChecksTest`: `requiredFreeBytesAddsFivePercentAndFiveHundredMegabytes`; `DownloadEngineTest`: `insufficientSpaceFailsAFreshDownloadBeforeAnyWrite` | proven |
| The memory planner admits a model, makes its context smaller or refuses it with a reason | `memoryPlanner.test.ts`: `halves the context first and stops when it fits`, `rejects with a plain reason when nothing fits` | proven |
| Chat templates and reasoning have a test suite, and thinking has a default budget | `chatTemplates.test.ts`: `cover every supported family` (Qwen, Gemma, Llama, Mistral, Phi); `reasoningSplit.test.ts`: `holds back a partial open tag until it is complete`; `thinkingBudget.test.ts`: `sets the default budget and message` | proven |
| A long chat is shortened before the context window is full | `policy.test.ts`: `compacts at the trigger` | proven |
| The Galaxy S25 checks pin each model file by size and SHA-256 | `gates.test.ts`: `pins every model by size and SHA-256 and maps every gate role` | proven |
| A phone result needs 3 full answers without an interruption | `verify-models.test.ts`: `requires 3 complete answers and uninterrupted execution` | proven |
| The chat of the released app only uses a model on the phone | `Chat.test.tsx` in `src/screens/Simple`: `does not send chat to a saved remote model`; `EXTENDED_UI = false` in [features.ts](../src/config/features.ts) | proven |
| The released app has Chat, Models, History and Settings, with no field for an access token or a mirror address and no API server switch | `History.test.tsx`: `exposes Models and Settings as its only destinations`; `Models.test.tsx`: `shows only appearance, storage, version and problem report in settings` | proven |
| On Android 11 and later the models are in `Download/Mimir/models`, a folder you can open and copy files into | `paths.test.ts`: `supports Android API 30 and above only`; `ModelMigratorTest`: `movesAVerifiedCopyAndDeletesTheSourceLast`; `ModelValidatorTest`: `listingSkipsPartialsSidecarsAndCopies` | proven |
| The app does not ask for access to all files | [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml) has no `MANAGE_EXTERNAL_STORAGE` | proven |
| There is no analytics library, no sign-in and no subscription, and no server of ours for the chats | `package.json`, the Gradle files and the Android manifest name no analytics, crash report, ad, sign-in or payment library | proven |
| Android backup can hold a copy of the chats, encrypted on Android 9 and newer, and leaves the models out | `allowBackup` in the manifest; `clientSideEncryption` and `disableIfNoEncryptionCapabilities` in [the backup rules](../android/app/src/main/res/xml) | proven |
| Dictation runs on the phone | `whisperAsrEngine.test.ts`: `decodes locally without any download call` (`yarn test`) | proven |
| The app asks for access to the models folder once | `takePersistableUriPermission` in `ModelFolderModule.kt` | proven |
| You can delete a single conversation | `History.test.tsx`: `confirms before deleting the selected conversation` | proven |
| The camera permission is declared, but the released app has no button for it | `android.permission.CAMERA` in the manifest; no file in `src/screens/Simple` uses the camera | proven |
| The API server of the full interface is off at each start, stays on the phone, needs a token and has its own switch for the Wi-Fi | `LocalApiServerStore.test.ts`: `starts disabled and stopped every launch`, `binds loopback by default and shows the loopback URL`, `generates and enforces a random bearer token when Keychain has none, and supports live rotation`, `binds the Wi-Fi address (not 0.0.0.0) with LAN on and shows the Wi-Fi URL` (`yarn test`) | proven |
| It installs on Android 7 or newer, on arm64, next to PocketPal | `minSdkVersion = 24` in `android/build.gradle`, `applicationId "com.solarityai.mimir"` in `android/app/build.gradle`; the release file is `mimir-v0.1.17-arm64.apk` | proven |
| Each release from `main` is a real release, and a pre-release is made only on request | `release-workflow.test.js`: `publishes a real Latest release by default, a pre-release only when asked` (`yarn test`); [releases](https://github.com/Solarity-AI/mimir-offline-ai-android/releases) | proven |
| The release has a SHA-256 file | `mimir-v0.1.17-arm64.apk.sha256` in [release v0.1.17](https://github.com/Solarity-AI/mimir-offline-ai-android/releases/tag/v0.1.17) | proven |
| The app builds from source and its native tests pass | [Android build run of 2026-12-21](https://github.com/Solarity-AI/mimir-offline-ai-android/actions/runs/50979508655) | proven |
| It is a fork of PocketPal AI v1.25.1 plus 5 upstream fixes, under the MIT License | [NOTICE.md](../NOTICE.md), tag `upstream-v1.25.1`, [LICENSE](../LICENSE) | proven |
| The website has no tracker, no cookie and no outside script | Its Content-Security-Policy starts with `default-src 'none'`; `curl -sI https://solarity-ai.github.io/mimir-offline-ai-android/` shows no cookie (2026-12-22) | proven |

## Not proven yet

The issues describe related work. Closing an issue does not establish a claim without the evidence listed here.

| Claim | What is missing | Related issues | State |
| --- | --- | --- | --- |
| A full chat in airplane mode | A recorded chat on a phone without a connection | [issue 38](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/38) | not proven |
| It runs well on the Galaxy S25 | Published results from the [device checks](device-gates.md) | [issue 22](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/22) | not proven |
| The suggested models work in Mimir | [Model verification results](verified-models.md) list 0 files with complete results on a phone | [issue 317](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/317) | not proven |
| It never crashes | No test can prove this. The app skips a setting that crashed on the last load. A device run can count crashes over a fixed number of loads. | [issue 10](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/10) (closed), [issue 22](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/22) | not proven |
| The app sends nothing else over the network | A recording of all traffic. The airplane mode check does not cover searches or downloads from Hugging Face. | [issue 38](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/38) | not proven |
| An update keeps your chats and models | A recorded update from one release to the next | [issue 526](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/526) | not proven |
| Models stay in the folder after an uninstall | A recorded uninstall showing that the files remain in the visible folder | [issue 51](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/51) (closed) | not proven |
| The model sizes suggested for each amount of memory fit | Measured results for each memory class. The current sizes are estimates. | [issue 121](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/121) | not proven |
| It works on every arm64 phone with Android 7 or newer | A published list of tested phones. The proposed checks cover selected devices, not every arm64 phone. | [issue 255](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/255) | not proven |
| Local API server and document chat | The current release lacks both features. The offline check needs a recorded run with both enabled. | [issue 38](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/38) | not proven |
