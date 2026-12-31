# Mimir for Android

These rules cover the default interface in `src/screens/Simple/`. Its colors are in
`src/screens/Simple/theme.ts`, its shared sizes in `src/screens/Simple/Layout.tsx`.
Who the app is for is in [docs/PRODUCT.md](docs/PRODUCT.md).

## The experience

Open directly into a private conversation. A person opening the app for the
1st time needs to know which model to download, how much room it needs and
when it is ready. A returning user needs the model name, the conversation,
a place to type and a way to find another chat.

Use the original Mimir mark on a night-blue canvas. Keep 1 clear action per
state. Keep the conversation in a centered reading column. Offer a model that
fits before asking anyone to search a catalog.
Use the launcher artwork for brand continuity, Android Files for the folder
action and keep the input above the keyboard.

| Screen | Visible by default | Next action |
| --- | --- | --- |
| Chat without a model | The small, medium and large starter models that fit, each with size, memory and fit | Choose 1, Download and start, then progress |
| Empty chat | 1 welcome line, 3 examples, then Summarize, Translate and Rewrite | Tap an example to send, or start a message with 1 of the 3 and add the text |
| Conversation | Model name, a thin bar that shows how full the model's memory of the chat is, messages, a light bulb that turns thinking on or off for this chat when the model can think, Instructions for this chat, New chat, Edit below the last question, Report this answer, Answer with another model below the last answer when a 2nd model is on the phone; the speed of each answer in small, muted text; the cited pages below an answer about documents | Type or dictate and send, ask the documents, or open a cited page |
| Editing the last question | The conversation, a line that says sending replaces the question and its answer, and the question in the message field; an unsent message returns afterwards | Send or cancel |
| Instructions for this chat | 1 sentence, 1 text field; the header icon has a check mark while a chat uses them | Save or cancel |
| Answer with another model | The other models on the phone with their size, and a line that says the new answer replaces the last one; the old answer stays until the model is loaded | Choose 1 or cancel |
| Long chat | The bar has passed its mark, and 1 line says that the model may get older messages shortened | Keep writing or start a new chat |
| Interrupted answer | The text so far and a line that says it was cut | Try again |
| Drawer | Search in titles and messages, pinned chats first and then the newest, then Models, Documents and Settings | Switch, pin, rename or delete |
| Models | Search, a filter by kind when a model takes more than text, and 2 closed category cards, each holding 3 closed size cards | Open a card, then load, download or delete |
| Documents | Search model with its size, then the documents, newest first; search, filters and sorting from 6 documents | Download the search model, then add documents |
| Document text | 1 page of text: page 1, or the part that an answer used, marked | Read, turn the page or go back to where it was opened |
| Settings | Light or dark, folder, version, problem report | Choose 1 item |

### Taste

The conversation takes priority. Keep a single column with generous margins,
solid surfaces and 1 cyan accent. No pink, magenta, tabs, floating decorations,
feature tours or nested settings. Leave technical details inside the problem
report and the opened details of a model; the speed below an answer and the
bar in the chat header are the only exceptions. Reasoning starts closed under
Thinking. Keep the final answer readable even when reasoning is long. Never expose a blank finished message.

## Implementation

| Role | Dark | Light |
| --- | --- | --- |
| Canvas | #09182C | #BCD8EF |
| Surface | #112944 | #D4E9F9 |
| Raised | #1B3956 | #A6C9E4 |
| Border | #31577C | #6E9CBE |
| Main text | #F0F7FF | #09182C |
| Secondary text | #B2CBE2 | #284966 |
| Accent | #55DBEE | #005B73 |
| On accent | #071C30 | #F0F7FF |

Use system type at 17 sp for messages, 14–15 sp for supporting text and
22–26 sp for headings and the welcome line. Keep touch areas at least 48 dp. Use
16 dp side margins, 18 dp between the blocks of a page and 8–14 dp between
related rows. Use 12 dp corners for cards and rows, 16 dp for panels and
messages, 24 dp for buttons and 28 dp for the composer. Limit the reading
column to 760 dp. From 1200 dp, Welcome may use 1040 dp and Models 1120 dp
with its 2 category cards side by side, each at its own height. From 1440 dp
the opened history is 360 dp wide, beside the column and without a dark overlay. Respect
safe areas, larger type and the keyboard. Let long names wrap in rows. Shorten
them to 1 line in the chat header, to 2 lines in the history, in cited sources,
above the input and above the text of a document, and to 3 lines in the list of
documents. Native drawer motion is sufficient. Keep interaction feedback immediate
and support reduced motion without custom transitions.

Check 360 × 780, 1536 × 960 and 2560 × 1440. Use empty, downloading,
interrupted, ready, long-name, small-memory and dense history cases. Verify
both themes, 1-tap examples, keyboard dismissal, load recovery, folder
migration, confirmation before deletion and a return to chat after loading.

Checked against commit c2e8952486e79db66b77682f8314fe323369f30d.
