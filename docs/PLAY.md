# Play Store readiness

The state of each item that Google Play reviews, for the default build (`EXTENDED_UI = false`). `scripts/__tests__/play-readiness.test.js` fails when the manifest and this page disagree.

## Checklist

| Item | State | Detail |
|---|---|---|
| Report an answer | done | "Report this answer" is below each finished answer. After a confirmation it copies the answer and opens the public answer report form of this repository |
| Report without leaving the app | open | Play's AI-generated content policy asks for reports that do not leave the app. That needs a private place to receive them, and the fork has no server. See [Before the listing](#before-the-listing) |
| Default system prompt | explained | See [System prompt](#system-prompt) |
| Data safety answers | drafted | See [Data safety](#data-safety) |
| Foreground service types | done | See [Foreground services](#foreground-services) |
| Storage permissions | done | Both stop at Android 9 (`maxSdkVersion="28"`), so Android 13 and newer never receive them |
| No bundled weights | done | The repository holds no model weights. The app downloads a model only when the user asks for it. The build adds 2 small files that read scanned PDFs in English and Turkish |

## System prompt

The app adds no system prompt of its own. A model that carries a preset prompt in its chat settings keeps it; a model added from Hugging Face starts with an empty one.

The user can write instructions for a single chat with the text icon in the chat header. They go to the model as the system prompt of that chat, replace a preset prompt, and are empty until the user writes them.

A prompt for every model is left out for 2 reasons:

- Some chat templates refuse a system message, so a forced prompt can make a working model fail.
- It changes the answers of every model, and the model checks so far ran without it.

## Permissions

| Permission | Why the app declares it |
|---|---|
| `INTERNET` | Search and download models |
| `ACCESS_NETWORK_STATE` | Know when a download can continue |
| `RECORD_AUDIO` | Dictation, transcribed on the phone |
| `CAMERA` | Photo and QR features of the extended interface; the default interface does not use it |
| `POST_NOTIFICATIONS` | Show download progress and when a local answer is being written |
| `RUN_USER_INITIATED_JOBS` | Keep a download the user started running on Android 14 and newer |
| `WAKE_LOCK` | Keep a foreground download or a local answer running with the screen off |
| `FOREGROUND_SERVICE` | Required by the services below |
| `FOREGROUND_SERVICE_DATA_SYNC` | Type permission for downloads |
| `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | Type permission for reading answers aloud |
| `READ_EXTERNAL_STORAGE` | Android 9 and older only |
| `WRITE_EXTERNAL_STORAGE` | Android 9 and older only: save files to Download |

Libraries can add more permissions to the built app. Compare the list in Play Console with this table when the first bundle is uploaded.

## Foreground services

| Service | Type | Use |
|---|---|---|
| `DownloadForegroundService` | `dataSync` | Finishes a model download the user started when the phone stops the normal download job |
| `SpeechPlaybackService` | `mediaPlayback` | Reads an answer aloud with a stop control; extended interface only |
| `AnswerService` | `shortService` | Protects a local reply for up to 150 seconds when the user leaves the app. Its notification contains no messages. |
| `BackgroundProofService` | `dataSync` | Test run started over adb. It needs the `DUMP` permission, which other apps cannot hold |

Android's [short service](https://developer.android.com/develop/background-work/services/fgs/service-types#short-service)
uses `FOREGROUND_SERVICE` without a type-specific permission.

Play Console asks for a description and a video for each declared type.

## Data safety

Draft answers, from reading the code. No recording of the app's traffic exists yet (see [What is proven](what-is-proven.md)).

| Question | Draft answer | Reason |
|---|---|---|
| Does the developer collect data? | No | The fork has no server, analytics, ads or crash upload |
| Is data shared with third parties? | Declare the model search text | Hugging Face receives the search text, the names of the requested files and the phone's IP address |
| Are chats sent anywhere? | No | Models run on the phone. A chat leaves it only when the user copies, shares or reports it |
| Is audio sent anywhere? | No | Dictation runs on the phone |
| Is data encrypted in transit? | Yes | Hugging Face addresses use `https` |
| Can users delete their data? | Yes | Delete a chat in the history, or uninstall the app |

Android's own backup can hold the chat database in the user's Google account. The backup rules allow this only with encryption, and they leave out the model folders.

A build with `EXTENDED_UI = true` adds remote servers and web search, so it needs its own answers.

## Before the listing

These need the owner:

- [ ] Choose where private, in-app answer reports go, such as an email address or a small server.
- [ ] Decide whether to remove `CAMERA` and `BackgroundProofService` from the Play build. Neither serves the default interface.
- [ ] Confirm the data safety answers and publish a privacy policy page.
- [ ] Decide whether the uncensored models fit Play's content policy.
