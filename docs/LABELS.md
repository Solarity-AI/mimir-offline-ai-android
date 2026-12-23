# Labels

Every issue gets 1 difficulty label, 1 or more area labels and, when it applies, a device label.

## Difficulty

| Label | Meaning |
|---|---|
| `difficulty: easy` | Up to 4 h; JS/TS or config only |
| `difficulty: medium` | 4–10 h; may touch Kotlin |
| `difficulty: hard` | 10 h or more; native and JS, needs design care |

## Area

| Label | Meaning |
|---|---|
| `area: native` | Kotlin, C++ and JNI |
| `area: models` | Model files and downloads |
| `area: memory` | Memory estimate and planning |
| `area: chat` | Chat, templates and context |
| `area: rag` | Document search and citations |
| `area: voice` | Speech to text and text to speech |
| `area: api` | Local OpenAI-compatible server |
| `area: ci` | CI, scripts and device harness |
| `area: store` | App id, branding and store policy |

## Other

| Label | Meaning |
|---|---|
| `needs-device: s25` | Must pass on the Galaxy S25 device runner before merge |
| `needs-device: test` | Must run on a test device before merge: Pixel 10, Galaxy A15 or Samsung tablet SM-X940 |
| `ai-ready` | The spec is complete and its dependencies are closed: an agent can pick it |

## Milestones

| Milestone | Scope |
|---|---|
| MVP | Stable loads, safe downloads, memory planner, templates, context policy, S25 harness |
| v1 | Local API hardening first, then document search with page citations |
| v2 | Later features |
