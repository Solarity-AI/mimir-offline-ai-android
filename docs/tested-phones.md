# Tested phones

The phones and tablets on which a test build of Mimir ran models, from the run records in this repository. A device that is not listed was not tested. That does not mean Mimir fails there.

| Device | Memory | Check | Mimir test build | Last run | Model files tried | Passed |
|---|---|---|---|---|---:|---:|
| Galaxy S25 Ultra | 11.7 GB | Long answers | 0.1.0-mvp.11, 0.1.0-mvp.12 | 2026-12-18 | 15 | 5 |

No published run yet: Pixel 10, Galaxy A15, Samsung tablet SM-X940.

- **Memory** is what Android reports, which is less than the size on the box.
- **Long answers** asks 3 questions per model file. A file passes when each answer has at least 5,000 visible characters and 60% distinct 5-word sequences, and the app stays running.
- **Catalog check** asks 1 short question for each kind of input a model takes.
- **Passed** counts this phone check only. [Model verification results](verified-models.md) also need desktop checks of the same file, so they can list fewer files.

The records do not hold the Android version. How the checks work: [device gates](device-gates.md).
