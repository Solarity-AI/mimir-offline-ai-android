<p align="center"><a href="https://solarityai.com"><img src="docs/assets/solarity-ai-logo.png" alt="Solarity AI" height="44"></a></p>

# Mimir: private offline AI on Android

A hardened fork of [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai) by Asghar Ghorbani: offline LLM chat on your Android phone, tuned to fall back instead of crash.

Stores and releases name it **Mimir · Offline AI**; the home-screen label is **Mimir**.

Tested first on the Galaxy S25 (Snapdragon 8 Elite for Galaxy).

| What this fork adds | Status |
|---|---|
| Capability broker: picks GPU, NPU or CPU and falls back on failure | MVP, in progress |
| Crash containment: a load that crashed once never crashes again | MVP, in progress |
| Safe model downloads: resume, SHA-256 and GGUF checks, free-space check | MVP, in progress |
| Memory planner: admit, shrink or reject a model before it loads | MVP, in progress |
| Chat template and reasoning test suite, thinking budget | MVP, in progress |
| Automatic context policy for long chats | MVP, in progress |
| Galaxy S25 gate and benchmark harness | MVP, in progress |
| Local OpenAI-compatible API: auth, LAN controls, queue limits | v1, planned |
| Document chat (PDF, DOCX) with page citations | v1, planned |

## Credit

This project is built on [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai), released under the MIT License.

The fork starts from upstream release `v1.25.1` (tag `upstream-v1.25.1` here) plus 5 upstream fixes merged after it; see [NOTICE.md](NOTICE.md).

Upstream's own README, unchanged, is in [docs/UPSTREAM_README.md](docs/UPSTREAM_README.md).

## Install

Download the APK from [Releases](https://github.com/Solarity-AI/mimir-offline-ai-android/releases) and open it on an arm64 Android phone (Android 7 or newer).

Pre-releases are test builds. Update an existing Mimir installation in place to keep its chats and models. The maintainers' test devices install each new release automatically within 5 minutes of publication, so keep the asset names `mimir-<tag>-arm64.apk` and `.sha256` and 1 pre-release label family (`mvp.N`); releases are cut at most once a day (#291).

Open Mimir and choose a model. Check the download size and free storage before starting. Mimir reserves an extra 5% of the remaining download plus 500 MiB. Tap a suggested message or type your own once the model is ready. Use **Models** to download or switch models.

See the [model verification results](docs/verified-models.md) for the exact files tested. A phone result requires 3 answers of at least 5,000 visible characters each without a process interruption. An emulator check estimates fit on a smaller device. If a file says **Not verified with Mimir**, it may fail to load or stop early.

On Android 11 and later, open **Models → Open folder** to find `Download/Mimir/models`. Existing private downloads move there automatically after verification. Files in this shared folder can survive uninstall. Conversations remain private to the app and are removed on uninstall.

The minimal build has no adjustable generation controls. Set `EXTENDED_UI` to `true` in [features.ts](src/config/features.ts) and rebuild to restore the complete navigation, onboarding, model controls and optional tools.

## Build

```bash
yarn install
scripts/ci/write-placeholder-config.sh
cd android && ORG_GRADLE_PROJECT_rnllamaBuildFromSource=false ./gradlew assembleProdDebug -PreactNativeArchitectures=arm64-v8a
```

Needs Node 22, JDK 17 and the Android SDK (platform 37, NDK 27.3.13750724).

## Contributing

Pick an open issue; each one says what done means and what it depends on.

`yarn lint`, `yarn typecheck` and `yarn test` must pass; CI runs them on every pull request from a branch of this repository. CI does not run on pull requests from forks; a maintainer reviews those first.

## License

The code is under the [MIT License](LICENSE), as upstream's is; the Solarity AI name and logo are not, see [TRADEMARKS.md](TRADEMARKS.md).

PocketPal is the name of the upstream project by Asghar Ghorbani; this fork is not made or endorsed by its author.

---
Made by [Solarity AI](https://solarityai.com) · Always Better.
© 2026 Solarity AI LLC. Solarity AI™ and the Solarity AI logo are trademarks of Solarity AI LLC. Code under the [MIT License](LICENSE); see [TRADEMARKS.md](TRADEMARKS.md).
