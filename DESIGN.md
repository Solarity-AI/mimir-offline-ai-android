# Mimir for Android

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
| Chat without a model | Gemma 3 1B, size and fit | Download and start, then progress |
| Empty chat | 1 welcome line, 3 examples | Tap an example to send |
| Conversation | Model name, messages, New chat, Report this answer; the cited pages below an answer about documents | Type or dictate and send, or open a cited page |
| Drawer | Search and newest chats first, then Models, Documents and Settings | Switch, rename or delete |
| Models | Search and 2 closed category cards, each holding 3 closed size cards | Open a card, then load, download or delete |
| Documents | Search model with its size, then the documents, newest first | Download the search model, then add documents |
| Document text | 1 page of text: page 1, or the part that an answer used, marked | Read, turn the page or go back to where it was opened |
| Settings | Light or dark, folder, version, problem report | Choose 1 item |

### Taste

The conversation takes priority. Keep a single column with generous margins,
solid surfaces and 1 cyan accent. No pink, magenta, tabs, floating decorations,
feature tours or nested settings. Leave technical details inside the problem
report. Reasoning starts closed under Thinking. Keep the final answer readable
even when reasoning is long. Never expose a blank finished message.

## Implementation

| Role | Dark | Light |
| --- | --- | --- |
| Canvas | #09182C | #BCD8EF |
| Surface | #112944 | #D4E9F9 |
| Raised | #1B3956 | #A6C9E4 |
| Main text | #F0F7FF | #09182C |
| Secondary text | #B2CBE2 | #284966 |
| Accent | #55DBEE | #005B73 |
| On accent | #071C30 | #F0F7FF |

Use system type at 16–18 sp for messages, 14–15 sp for supporting text and
22–26 sp for the welcome line. Keep touch areas at least 48 dp. Use a 4 dp
spacing unit, 16 dp side margins and 12 dp between related rows. Use 12 dp
corners for message surfaces and 24 dp for the composer. Limit the reading
column to 760 dp. From 1200 dp, Welcome may use 1040 dp and Models 1120 dp
with its 2 category cards side by side, each at its own height. Keep
history beside it on large displays. Respect safe areas, larger type and the
keyboard. Let long names wrap in rows and shorten them only in the header. Native drawer
motion is sufficient. Keep interaction feedback immediate and support
reduced motion without custom transitions.

Check 360 × 780, 1536 × 960 and 2560 × 1440. Use empty, downloading,
interrupted, ready, long-name, small-memory and dense history cases. Verify
both themes, 1-tap examples, keyboard dismissal, load recovery, folder
migration, confirmation before deletion and a return to chat after loading.
