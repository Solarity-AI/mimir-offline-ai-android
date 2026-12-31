<p align="center"><a href="https://solarityai.com"><img src="docs/assets/solarity-ai-logo.png" alt="Solarity AI" height="44"></a></p>

# Mimir: private offline AI on Android

**Live demo:** https://solarity-ai.github.io/mimir-offline-ai-android/ (what the app does and how to install it; the app itself runs on a phone)

A hardened fork of [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai) by Asghar Ghorbani: offline LLM chat on your Android phone, tuned to fall back instead of crash. Each claim and its proof: [What is proven](docs/what-is-proven.md).

Stores and releases name it **Mimir · Offline AI**; the home-screen label is **Mimir**.

The [device checks](docs/device-gates.md) are written for the Galaxy S25 (Snapdragon 8 Elite for Galaxy). No run is published yet.

## Start with 1 command

```bash
git clone https://github.com/Solarity-AI/mimir-offline-ai-android.git
cd mimir-offline-ai-android
./start.sh
```

It installs the packages and runs the unit tests behind the table below. It needs Node 22.21 or newer and an internet connection for the packages, but no phone, Android SDK or account. A good run ends with `OK: every feature test passed`. On Windows, run it in WSL.

To use Mimir on your phone, [install the release](#install).

## What this fork adds

| What this fork adds | Status |
|---|---|
| Capability broker: picks GPU, NPU or CPU and falls back on failure | MVP, in progress |
| Crash containment: a setting that crashed a load is skipped at the next start | MVP, in progress |
| Safe model downloads: resume, SHA-256 and GGUF checks, free-space check | MVP, in progress |
| Memory planner: admit, shrink or reject a model before it loads | MVP, in progress |
| Chat template and reasoning test suite, thinking budget | MVP, in progress |
| Automatic context policy for long chats | MVP, in progress |
| Galaxy S25 gate and benchmark harness | MVP, in progress |
| Local OpenAI-compatible API: auth, LAN controls, queue limits | v1, planned |
| Document chat (PDF, DOCX) with page citations | MVP, in progress |

## Credit

This project is built on [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai), released under the MIT License.

The fork starts from upstream release `v1.25.1` (tag `upstream-v1.25.1` here) plus 5 upstream fixes merged after it; see [NOTICE.md](NOTICE.md).

Upstream's own README, unchanged, is in [docs/UPSTREAM_README.md](docs/UPSTREAM_README.md).

## Install

Download the APK from [Releases](https://github.com/Solarity-AI/mimir-offline-ai-android/releases) and open it on an arm64 Android phone (Android 7 or newer).

Take the release marked **Latest**: every release from `main` is a real release. A release marked **Pre-release** is a test build made only on request. To update, install the new APK over the old one; a recorded check that chats and models stay is still to come. The maintainers' test devices install each new release automatically within 5 minutes of publication, so keep the asset names `mimir-<tag>-arm64.apk` and `.sha256` and at most 1 release a day (#291).

To go back, open the notes of the newest release: generated notes link the APK of the release before it. Android does not install an older version over a newer one, so uninstall Mimir first. That deletes your chats and settings on the phone.

Open Mimir and choose a model. Check the download size and free storage before starting. Mimir reserves an extra 5% of the remaining download plus 500 MiB. Tap a suggested message or type your own once the model is ready. Use **Models** to download or switch models.

See the [model verification results](docs/verified-models.md) for the exact files tested. A phone result requires 3 answers of at least 5,000 visible characters each without a process interruption. An emulator check estimates fit on a smaller device. If a file says **Not verified with Mimir**, it may fail to load or stop early. The devices with a published run are in [Tested phones](docs/tested-phones.md).

On Android 11 and later, open **Models → Open folder** to find `Download/Mimir/models`. Existing private downloads move there automatically after verification. Files in this shared folder can survive uninstall. Conversations are in the app's private storage, which Android removes on uninstall. If Android backup is on, your Google backup can hold a copy of them, encrypted on Android 9 and newer.

The minimal build has no adjustable generation controls. Set `EXTENDED_UI` to `true` in [features.ts](src/config/features.ts) and rebuild to restore the complete navigation, onboarding, model controls and optional tools.

## Build

Connect a phone with USB debugging on, then build the debug app and install it:

```bash
scripts/install-phone.sh
```

It keeps the chats of a debug build already on the phone. It does not replace a release from GitHub, which has another signature; it stops and says so.

To build the APK without a phone:

```bash
yarn install
cd android && ORG_GRADLE_PROJECT_rnllamaBuildFromSource=false ./gradlew assembleProdDebug -PreactNativeArchitectures=arm64-v8a
```

Needs Node 22, JDK 17 and the Android SDK (platform 37, NDK 27.3.13750724).

## Downloads per release

```bash
node scripts/release/downloads.js
```

It prints how often the APK of each release was downloaded, as GitHub counts it. That is not the number of users: updates and test downloads count too. The app itself reports nothing. Needs the [GitHub CLI](https://cli.github.com), signed in.

## Contributing

Pick an open issue; each one says what done means and what it depends on.

`yarn lint`, `yarn typecheck` and `yarn test` must pass; CI runs them on every pull request from a branch of this repository. CI does not run on pull requests from forks; a maintainer reviews those first.

## License

The code is under the [MIT License](LICENSE), as upstream's is; the Solarity AI name and logo are not, see [TRADEMARKS.md](TRADEMARKS.md).

PocketPal is the name of the upstream project by Asghar Ghorbani; this fork is not made or endorsed by its author.

---
Made by [Solarity AI](https://solarityai.com) · Always Better.
© 2026 Solarity AI LLC. Solarity AI™ and the Solarity AI logo are trademarks of Solarity AI LLC. Code under the [MIT License](LICENSE); see [TRADEMARKS.md](TRADEMARKS.md).
