# Product principles

What Mimir is for. This page describes the default build (`EXTENDED_UI = false` in `src/config/features.ts`), the one we release. How it looks is in [DESIGN.md](../DESIGN.md), what it protects in [SECURITY.md](SECURITY.md).

The source of each statement is in brackets. **Proposal** marks a statement that no file or decision covers yet; the owner corrects those.

## Who it is for

People who want to chat with an AI model on their own Android phone, without an account and without sending the chat to a server (`README.md`, `docs/what-is-proven.md`). They do not need to know what a backend, a quant or a context window is (**proposal**).

| What they can do | Source |
|---|---|
| Chat with a model on the phone | `src/screens/Simple/Chat.tsx` |
| Find, download, switch and delete models | `src/screens/Simple/Models.tsx`, `src/services/downloads/` |
| Ask questions about their own documents, with the cited page | `src/screens/Simple/Documents.tsx`, `src/services/rag/` |
| Dictate a message | `src/services/asr/` |
| Get the GPU, NPU or CPU chosen for them, with a fallback | `src/services/capability/` |

## What matters most

When 2 of these conflict, the higher one wins. The order is a **proposal**; each point has its source.

1. **Private.** The model, the dictation and the search in documents run on the phone (`docs/what-is-proven.md`, `src/services/rag/`).
2. **It keeps working.** A model that needs too much memory gets a smaller context or is refused with a reason. A GPU or NPU setting that crashed a load is skipped at the next start (`docs/what-is-proven.md`, `src/services/capability/sentinel.ts`).
3. **Nothing gets lost.** An interrupted answer keeps its text and offers "Try again" (`DESIGN.md`). A stopped download continues where it stopped (`docs/what-is-proven.md`).
4. **Honest.** A loading problem says why it failed and what to do next (`src/components/ModelLoadProblemSheet/ModelLoadProblemSheet.tsx`). Each claim about the app is listed as proven or as not proven yet (`docs/what-is-proven.md`).
5. **Simple.** 1 clear action per state (`DESIGN.md`). Generation controls and optional tools stay in the extended interface (`README.md`).
6. **Fast.** Speed counts after the points above (**proposal**).

## What we never build

The source shows that the default build holds to each line today. That it stays so is a **proposal**.

- A chat that goes to a model on another computer. It leaves the app only when the user copies or reports it, or through the phone's own backup (`docs/what-is-proven.md`, `docs/SECURITY.md`).
- An account, ads or a collection of usage data (`docs/what-is-proven.md`, `docs/PLAY.md`).
- A deletion of a chat, a document or a model without a confirmation (`src/screens/Simple/History.tsx`, `src/screens/Simple/Documents.tsx`, `src/screens/Simple/ModelLibrary.tsx`).
- A model that we call verified without a recorded result on a phone (`docs/verified-models.md`).
- A model download that the user did not ask for (`docs/PLAY.md`).

## How to decide

1. Does a point under "What we never build" forbid it? Then do not build it (**proposal**).
2. Is it listed under "Changes that need the owner"? Ask in the issue before you start (`docs/SECURITY.md`).
3. Is it an option for experts? It goes into the extended interface, behind `EXTENDED_UI` (`README.md`).
4. Is it a new model? It goes into 1 of the 6 cards on the Models page (`AGENTS.md`).
5. Is it a new claim about the app? Add its proof or list it as not proven yet (`docs/what-is-proven.md`).
6. Still open? Follow the order under "What matters most", take the smaller change and say so in the pull request (**proposal**).
