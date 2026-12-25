# Product principles

What Mimir is for. These pages describe the default build (`EXTENDED_UI = false` in [features.ts](../src/config/features.ts)), which is the one we release. How it looks is in [DESIGN.md](../DESIGN.md), what it protects in [SECURITY.md](SECURITY.md).

## Who it is for

People who want to chat with an AI model on their own Android phone, without an account and without sending the chat to a server. They do not need to know what a backend, a quant or a context window is.

## What matters most

When 2 of these conflict, the higher one wins.

1. **Private.** The model, the dictation and the search in documents run on the phone.
2. **It keeps working.** A model that needs too much memory is made smaller or refused with a reason. A setting that crashed a load is skipped at the next start.
3. **Nothing gets lost.** Chats, questions without an answer and half-finished downloads survive a problem where that is possible.
4. **Honest.** The app says what failed and what to do next. A model without a phone result is marked as not verified. We claim only what [What is proven](what-is-proven.md) lists as proven.
5. **Simple.** 1 clear next step per screen. An option for experts goes into the extended interface.
6. **Fast.** Speed counts after the points above.

## What it does

| Part | Code |
|---|---|
| Chat with a model on the phone | `src/screens/Simple/Chat.tsx` |
| Find, download, switch and delete models | `src/screens/Simple/Models.tsx`, `src/services/downloads/` |
| Ask questions about own documents, with the cited page | `src/screens/Simple/Documents.tsx`, `src/services/rag/` |
| Dictate a message | `src/services/asr/` |
| Choose GPU, NPU or CPU and fall back | `src/services/capability/` |

Remote servers, web search, the local API server and reading aloud belong to the extended interface, which is off in our releases.

## What it never does

- Send a chat to a model on another computer. A chat leaves the app only when the user copies or reports it, or through the phone's own backup (see [SECURITY.md](SECURITY.md)).

- Ask for an account, show ads or collect usage data.

- Download a model that the user did not ask for.

- Delete a chat, a document or a model without a confirmation.

- Call a model verified without a recorded result on a phone (see [Model verification results](verified-models.md)).
