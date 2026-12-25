# Security principles

What Mimir protects, from whom, and which changes need a maintainer. "Default build" means `EXTENDED_UI = false` in [features.ts](../src/config/features.ts), the one we release.

## Report a problem

Open an issue with the [bug form](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/new?template=bug.md). For a harmful answer, use "Report this answer" in the app.

Issues are public. Leave out personal data, keys and the steps of an attack that would put users at risk; say that you have them.

## What is at risk

| What | Where it is | Protection |
|---|---|---|
| Chats | Database in the app's private storage | Android's app sandbox. The app does not encrypt the database itself |
| Imported documents and their text | The app's private storage | Same as chats, and left out of the cloud backup |
| Chats in the Google backup | The user's Google account | [Backup rules](../android/app/src/main/res/xml/backup_rules_12_plus.xml) allow it only with encryption |
| Model files | `Download/Mimir/models` on Android 11 and later | A shared folder: other apps with file access can see or change it |
| Keys and tokens (extended interface only) | Android Keystore, through `react-native-keychain` | Never write them to a log, a report or a setting |
| The release signing key | GitHub environment `release` | See [Runner security](../.github/RUNNER_SECURITY.md) |

## Threat model

| Threat | What stops it |
|---|---|
| A damaged or swapped model download | `DownloadEngine.kt` checks the size and the GGUF header, and the SHA-256 when one is known. Only huggingface.co itself can name that SHA-256, not a mirror |
| A model file that crashes the engine | `src/services/capability/` remembers a load that crashed and skips that setting at the next start |
| A document that gives the model orders | It can change the answer, nothing more: the default build lets the model call no tools, and links and images in an answer do nothing |
| Another app that starts parts of Mimir | Only the main screen and 1 test service are exported in [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml). The test service needs the `DUMP` permission, which other apps cannot hold |
| A link that opens the app with bad data | `src/services/hubRunLink.ts` accepts 1 route and a checked model name. The default build ignores these links |
| Someone on the same Wi-Fi (extended interface only) | The API server is off at each start, stays on the phone until the user opens it to the Wi-Fi, and needs a key. See [Local API server](local-api-server.md) |
| Code from a pull request that reaches the signing key | Forks do not run on our runner; only `main` can release. See [Runner security](../.github/RUNNER_SECURITY.md) |

## Known limits

- The app allows plain `http`, because the extended interface connects to servers in the home network. Traffic to such a server can be read by others in that network.

- A model file that the user copies into the folder has no known SHA-256. The app checks only that it is a GGUF file.

- A bug in the native code that reads models or documents would run with the rights of the app.

- No recording shows yet that the app sends nothing else over the network. See [What is proven](what-is-proven.md).

## What is not a risk

- An offensive or false answer: that is a problem of the model. Use "Report this answer".

- Hugging Face sees the search text, the names of the requested files and the IP address. A download needs that.

- Someone with an unlocked phone, root access or a debugging connection can read what the app holds. Android gives them that access.

- Anyone can read the code, the model list and the checksums. They are public on purpose.

## Changes that need a maintainer

Ask in the issue before you start, and do not merge without a maintainer's approval:

- `.github/`, signing, releases and secrets.

- Permissions, exported parts, backup rules or network rules of the Android app.

- The checks of a download in `android/app/src/main/java/com/pocketpalai/download/`.

- The login, the network access or the web app switch in `src/services/localApiServer/`.

- A new server that the app contacts, or anything that sends chats, documents or audio away from the phone.

- `EXTENDED_UI` in a release.

- A new dependency with native code, or a changed file in `patches/`.
