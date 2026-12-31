# Security policy and principles

How to report a problem, what Mimir protects and which changes need the owner. "Default build" means `EXTENDED_UI = false` in `src/config/features.ts`, the one we release.

## Reporting a vulnerability

Please report security issues privately. **Don't open a public issue.**

- **Preferred:** use **Report a vulnerability** on the affected repository's **Security** tab
- **Email:** [hello@solarityai.com](mailto:hello@solarityai.com) with the subject `Security report`

Include the affected product, URL, or file, the steps to reproduce, and the impact.

If the **Security** tab shows no **Report a vulnerability** button, use the email address.

### What to expect

- We'll confirm we received your report within **3 business days**.
- We'll keep you updated until the issue is resolved.
- If you'd like, we'll credit you once a fix ships.

### Out of scope

- Reports from automated scanners with no demonstrated impact
- Social engineering, physical attacks, and denial-of-service testing

## What is at risk

| What | Where it is | Protection |
|---|---|---|
| Chats | Database in the app's private storage | Android's app sandbox. The app does not encrypt the database itself |
| Imported documents and their text | The app's private storage | Same as chats, and left out of the cloud backup |
| Chats in the Google backup | The user's Google account | Only with encryption: `android/app/src/main/res/xml/backup_rules_12_plus.xml`, before Android 12 `android/app/src/main/res/xml/backup_rules_legacy.xml` |
| Model files | `Download/Mimir/models` on Android 11 and later | A shared folder: other apps with file access can see or change it |
| The API server and its key (extended interface only) | `src/services/localApiServer/`, `src/store/LocalApiServerStore.ts` | A random key, or one that the user types, kept with `react-native-keychain`. Never write it to a log, a report or a setting |
| Crash data | A small file about the last model load, and after a crash an entry that counts for 30 days, both in the app's private storage | They hold the model's checksum, the backend, sizes, the time, the app version and the phone's Android build, no chat text: `src/services/capability/sentinel.ts`, `src/services/capability/quarantine.ts` |
| The release signing key | GitHub environment `release` | `.github/RUNNER_SECURITY.md` |

## Threat model

| Threat | Where | Protection in the code | Gap |
|---|---|---|---|
| A damaged or false model file | `android/app/src/main/java/com/pocketpalai/download/DownloadEngine.kt` | Checks the size and the GGUF header, and the SHA-256 when one is known. Only huggingface.co itself can name that SHA-256, not a mirror | A file that the user copies into the folder has no known SHA-256: only its GGUF header is checked |
| A model file that crashes the engine | `src/services/capability/sentinel.ts` | A load that crashed on the GPU or NPU is remembered, and that setting is skipped at the next start | The CPU is the last step, so a crash there is not skipped. A bug in the native code that reads models or documents would run with the rights of the app |
| A document that gives the model orders | `src/screens/Simple/Conversation.tsx` | The default build lets the model call no tools; links and images in an answer do nothing | It can change the answer |
| Another app that starts parts of Mimir | `android/app/src/main/AndroidManifest.xml` | This file exports only the main screen and 1 test service. The service needs the `DUMP` permission. Android gives it only to system parts or over a debugging connection, so a normal app cannot get it by itself | This row covers the app's own manifest, not the parts that libraries add |
| A link that opens the app with bad data | `src/services/hubRunLink.ts`, `App.tsx` | 1 route and a checked model name. The default build ignores these links | None known |
| Someone on the same Wi-Fi (extended interface only) | `src/services/localApiServer/connection.ts`, `src/store/LocalApiServerStore.ts` | The server is off at each start, stays on the phone until the user opens it to the Wi-Fi, and refuses each request without the key. Only a browser's preflight request gets an answer without it, with no content | The app allows plain `http` to every address. It is meant for servers in the home network, and others there can read that traffic |
| Crash data or a chat that leaves the phone | `src/components/ModelLoadProblemSheet/ModelLoadProblemSheet.tsx`, `src/utils/answerReport.ts`, `src/screens/Simple/Conversation.tsx` | No crash upload. The problem report is only copied. "Report this answer" copies the answer and, after a confirmation, opens the public GitHub form; the user pastes and sends it | What the user sends there is public. No recording of all network traffic exists yet: `docs/what-is-proven.md` |
| Code from a pull request that reaches the signing key | `.github/RUNNER_SECURITY.md` | Forks do not run on our runner; only `main` can release | Branches of this repository share 1 runner and its caches; the release uses neither |

## What is not a risk

- An offensive or false answer: that is a problem of the model. Use "Report this answer" in the app.
- Hugging Face sees the search text, the names of the requested files and the IP address. A download needs that.
- Someone with an unlocked phone, root access or a debugging connection can read what the app holds. Android gives them that access.
- Anyone can read the code, the model list and the checksums. They are public on purpose.

## Changes that need the owner

Ask in the issue before you start, and do not merge without the owner's approval:

- `.github/`, signing, releases and secrets.
- Permissions, exported parts, backup rules or network rules of the Android app.
- The checks of a download in `android/app/src/main/java/com/pocketpalai/download/`.
- The login, the network access or the web app switch of the API server: `src/services/localApiServer/`, `src/store/LocalApiServerStore.ts`.
- A new server that the app contacts, or anything that sends chats, documents or audio away from the phone.
- `EXTENDED_UI` in a release.
- A new dependency with native code, or a changed file in `patches/`.
- The section "Reporting a vulnerability": its reporting channel is the organization's shared policy, word for word.
