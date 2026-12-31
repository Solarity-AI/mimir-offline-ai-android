# Galaxy S25 device gates

One command runs the benchmark and the device gates on a Galaxy S25 and writes a pass or fail report.

```
host (Mac or Linux)                         Galaxy S25 (e2e APK)
scripts/s25/run-gates.sh  --- Wi-Fi adb --> pocketpal://e2e/benchmark?autostart=1
  pushes bench-config.json                  runner downloads, loads, generates
  pulls benchmark-report-*.json  <--------  writes the report per launch
  scripts/s25/cli.ts report  -> report.json, report.md, benchmark-median.json
```

## Gates

| Gate id     | What passes                                                      |
| ----------- | ---------------------------------------------------------------- |
| `models`    | Every test model downloads, loads and matches its pinned SHA-256 |
| `benchmark` | pp512/tg128 per backend, 5 launches, median, no regression       |
| `cycles`    | 100 load/generate/unload cycles (CPU and GPU), 0 native crashes  |
| `download`  | 20 app kills during a download, then a verified file that loads  |
| `corrupt`   | Truncated, extended or changed files never load                  |
| `cold-load` | The 8B Q4 model cold-loads and generates 10 times out of 10      |
| `lifecycle` | A run survives going to the background and screen-off            |
| `offline`   | Every feature works in airplane mode with 0 outbound sockets     |

Gate sets for `--gates`:

- `all`: every gate except `offline` (the default).

- `mvp`: every gate except `benchmark` and `offline`.

- `bench`: `models` and `benchmark`.

- A comma list of gate ids, for example `cycles,lifecycle`.

`offline` is guided: you use the app while the script watches, so it runs only when you name it.

Any other gate that loads a model also runs `models` first.

The models and their pinned hashes are in `e2e/fixtures/s25-models.json`. Counts and bench settings are in `scripts/s25/gates.ts`.

## What you need

- The e2e APK: `yarn android:build:e2e`. The prod APK has no benchmark runner.

- Android platform-tools (`adb`) and Node 22.18 or newer on the host.

- The phone and the host on the same Wi-Fi network.

- The phone on power, with no PIN, pattern or password lock, so the screen-off gate can wake it.

- About 8 GB free on the phone for the test models.

## Pair the phone over Wi-Fi

1. On the phone, open Settings, then About phone, then Software information, and tap Build number 7 times to turn on Developer options.

2. Open Settings, then Developer options, and turn on Wireless debugging.

3. Tap Wireless debugging, then Pair device with pairing code. The phone shows an IP address, a port and a 6-digit code.

4. On the host, pair with that address and code:

   ```bash
   adb pair 192.0.2.10:37123
   ```

5. On the Wireless debugging screen, read the IP address and port under "IP address & Port". This port is different from the pairing port. Connect to it:

   ```bash
   adb connect 192.0.2.10:41234
   ```

6. Check that adb sees the phone as `device`:

   ```bash
   adb devices
   ```

Pairing is kept. After a phone restart, only step 5 is needed, and the port changes each time Wireless debugging turns on.

## Run

```bash
# Check the phone and print the plan, change nothing
bash scripts/s25/run-gates.sh --dry-run

# Install an e2e APK, then run every gate
bash scripts/s25/run-gates.sh --apk android/app/build/outputs/apk/e2e/releaseE2e/app-e2e-releaseE2e.apk

# Only the benchmark, against the app already installed
bash scripts/s25/run-gates.sh --gates bench
```

Options:

- `--connect <ip:port>` runs `adb connect` first.

- `--backends cpu,gpu,hexagon` picks the benchmark backends.

- `--out <dir>` sets the report folder. The default is `e2e/debug-output/s25/<time>`, which git ignores.

- `--baseline <file>` sets the baseline. The default is `e2e/baselines/benchmark/galaxy-s25-sm8750.json` when it exists.

Environment:

- `ANDROID_SERIAL` picks the phone when adb sees more than one device.

- `S25_APP_ID` overrides the app id. The default is `com.solarityai.mimir.e2e`.

- `S25_RUN_TIMEOUT_S`, `S25_DOWNLOAD_TIMEOUT_S` and `S25_POLL_S` change the waits.

Exit codes: 0 every gate passed, 1 a gate failed or did not run, 2 bad arguments, 3 no device, app or tool.

The first run downloads about 7 GB of models over the phone's Wi-Fi. A full run takes a few hours.

## Report

The report folder holds:

- `report.md` and `report.json`: pass, fail or not run per gate, with the reason.

- `benchmark-median.json`: the benchmark medians in the baseline format.

- `gates/<gate>/`: the raw evidence (runner reports, attempts, this app's crash log).

A gate without full evidence never passes. When there is no baseline yet, the benchmark gate passes on its own runs, and the first S25 run's `benchmark-median.json` becomes `e2e/baselines/benchmark/galaxy-s25-sm8750.json`.

## How each gate works

- Every launch is a cold start: the script stops the app, removes old reports and opens the runner deep link with `autostart=1`.

- `download` deletes the 8B model on the phone, then 20 times opens the runner, waits for `downloading:` and kills the app with `am force-stop`. It cannot turn Wi-Fi off, because adb uses the same Wi-Fi. A last launch must finish the download, and the file must match its pinned SHA-256.

- `corrupt` copies the small test model, then changes it 4 ways with `run-as`: half its size, 4 KB longer, a zeroed header, and 64 random bytes in the middle. A case passes when the load fails without a crash, or when the app replaced the file with one that matches the pin. The original file is restored at the end.

- `cycles` runs 100 cells in one app session, so every cycle loads, generates and frees the model in the same process.

- `lifecycle` presses Home during the run and turns the screen off later, then brings the app back each time.

- `offline` waits until airplane mode is on, starts the app cold and names 5 tasks: chat, document chat, speech to text, text to speech and the local API. While you do each task it reads `/proc/net/tcp`, `tcp6`, `udp` and `udp6` every 5 s and keeps only this app's rows. See [Offline proof](#offline-proof).

- Crashes come from `adb logcat -b crash`. Only this app's crash blocks are kept.

## Offline proof

1. Install the chat, document search and speech models in the e2e app and add a document.

2. Turn airplane mode on. Keep adb connected: use USB, or turn Wi-Fi on again while airplane mode stays on.

3. Run the gate and follow its tasks. Answer `y` when a task worked:

   ```bash
   bash scripts/s25/run-gates.sh --gates offline
   ```

The gate passes when all 5 tasks worked, airplane mode stayed on, each task has at least 3 complete samples, the local server listened during the `api` task, and no sample shows a socket to another machine. Send the API request over `adb forward`: a client on the Wi-Fi network counts as a socket to another machine. A failed gate names the remote address and port, so check `report.md` and `gates/offline/sockets.log` before you publish them.

What it cannot see: a connection that opens and closes between 2 samples, a UDP packet sent without a connected socket, and traffic of other apps or system services.

## GitHub Actions

`.github/workflows/device-gates.yml` runs the same script on the self-hosted runner labelled `s25-host`. It runs only when started by hand, from this repository, and it uses no secrets.

1. The runner host must reach the phone with adb. Set `ANDROID_SERIAL` in the runner's environment when adb sees more than one device.

2. Start the workflow from the Actions tab. Pick the gates and the APK source: `installed`, `artifact` (a run id and an artifact name) or `url` (an https link).

3. The report is in the run summary and in the `s25-gate-report` artifact.

### Catalog check in GitHub Actions

The same workflow runs the [catalog check](#catalog-check) when `suite` is
`catalog`. It needs a self-hosted runner with the label `test-devices` that
reaches the 3 test devices with adb. Without that runner the run waits, and the
issue gets the note "device gate not run".

1. In the runner's own environment set 1 variable per device to its adb serial: `ANDROID_SERIAL_PIXEL_10`, `ANDROID_SERIAL_GALAXY_A15` and `ANDROID_SERIAL_GALAXY_TAB_SM_X940`. Never write a serial or an address into the workflow or an input: the log is public.

2. Start the workflow from the Actions tab. Pick `catalog`, the device, the category, the card and the APK source. `models` tests only the ids you name, for example `small-01,small-02`.

3. The results are in the run summary, the records in the artifact `catalog-check-<device>`. Download the artifacts of the 3 devices into 1 folder, then run `catalog-evidence` on it.

Each device runs 1 check at a time and 1 more can wait. A 3rd run for the same
device replaces the waiting one, so put all cards of a device into 1 run. A new
run starts without the records of the run before: name the models that are
still missing.

### Long answers on an unattended device

Build the arm64 test variant with the same engine as the release. Install it
in place. The command uses the isolated test app and the shell-only proof
service. It does not open a conversation, change device settings or clear the
normal app. Use a dedicated test installation. The service owns only the
staged model it marks in its private storage. An unrelated file stops the run.

```sh
node scripts/s25/cli.ts verify-models --class small --device "$ANDROID_SERIAL" --resume
```

Use `small`, `medium`, `large` or `all`. The command accepts 3 test devices:

| Test device | Model code | Name in a result |
| --- | --- | --- |
| Pixel 10 | `Pixel 10` | `pixel-10` |
| Galaxy A15 | `SM-A155…` or `SM-A156…` | `galaxy-a15` |
| Samsung tablet | `SM-X940…` | `galaxy-tab-sm-x940` |

Every other physical device ends with exit 2 and no result file, so a personal
phone is never used. A 6 GiB and an 8 GiB emulator also run, but they produce
no device evidence.

A device below a card's memory mark skips that card. The marks are the app's
own: 5 GB of reported memory for Small, 7 GB for Medium and 10 GB for Large.
So a 6 GiB emulator checks Small and an 8 GiB emulator checks Small and Medium.

Each result names the device, the app build and `engine`, the llama.rn version
of that build. Optional flags include `--model small-01`, `--limit 1`
for exclusive device scheduling, `--out` for a separate results directory and
`--cache` for a local directory of files named by their SHA-256 plus `.gguf`.

Keep the output directory private until validation. The default is
`e2e/reports/verification`. Use a fresh directory for each build. Each device
writes only into its own folder there, so several devices can run at the same
time, and resume, with the same directory. 2 emulators of the same size share a
name and need 2 directories. The catalog check needs its own directory too.

| File | Content |
| --- | --- |
| `<results>/<device>/<id>.json` | The result of 1 model |
| `<results>/<device>/summary.json` | 1 row per run: `date`, `seconds`, `attempted`, `passed` and `failed` |
| `<results>/<device>/state.json` and `bench-config.json` | What `--resume` and the device need |

Every run ends with its summary on the screen, also when an error stops it. The
time includes downloads and waits for a lost connection. An example, not a
measured result:

```text
galaxy-a15: 11 attempted, 10 passed, 1 failed in 9000 s
```

A model that was cut off counts as attempted only. `--resume` tests it again.

A directory with results directly in it is in the old layout. The command
refuses it with exit 2 and changes nothing there: choose a fresh one.

The recorded revision is the checkout used to build and run the test.
On a dropped connection the command retries every 60 s up to 30 times.
It rechecks the interrupted model from the beginning. Exit 0 means the
requested set is complete, 1 means incomplete and 2 means a check could not
run. Use the same options with `--resume` after restoring the connection.

Each pass requires 3 independent answers of at least 5,000 visible characters,
at least 60% distinct 5-word sequences per answer, matching file identity,
the expected load settings and no process loss or new exit. The app asks with
the sampling values of the model's maker, like a chat with that model. It takes
60 s between prompts and stops at 6,000 visible characters. Reports contain
measurements only. A limit records either the 6,000-character cutoff or the
engine's token ceiling, identified by `tokenLimit`. Either requires at least
5,000 visible characters. The test does not certify other device classes or files.

A model that cannot run is a failure and the run goes on with the next one. Its
result has `pass: false` and the reason in `stop`: `error:load` (the engine did
not load the file), `error:answer` (an answer broke off) or `killed` (the app's
process was lost).

### Catalog check

A catalog model is listed in the app only after it ran on the 3 test devices of
the table above. 1 command tests the models of a card on 1 device, a 2nd one
turns the results into the stars of `e2e/fixtures/verified-candidates.json`.
Install the same arm64 test build as for the long answers first.

```sh
node scripts/s25/cli.ts catalog-check --device "$ANDROID_SERIAL" --category all --class small
node scripts/s25/cli.ts catalog-evidence --from e2e/reports/catalog
node scripts/s25/cli.ts catalog-evidence --from e2e/reports/catalog --write
```

`--category` is `censored`, `uncensored` or `all`, `--class` is `small`,
`medium`, `large` or `all`. Optional: `--model small-01,small-02` tests only
these models, `--resume` continues an interrupted run of the same commit,
`--out` sets another results folder, `--cache` takes the model files from a
local folder, named by their SHA-256 plus `.gguf`.

The seats per category, card and kind (text, image, audio, omni) are in the
catalog file. The run walks each group in rank order and stops when its seats
have a pass, so a reserve is tested only when a higher rank fails.

A model passes on a device when:

- its files arrive with the pinned size and SHA-256, and it loads;

- the text reply has at least 300 visible characters and runs at 4 (Small), 3 (Medium) or 2 (Large) tokens per second or faster;

- the reply to each other kind it takes in holds the expected word;

- its replies have 0 thinking tokens when the catalog says `none`, and more than 0 when it says `always`;

- the app has 0 new process exits. A low-memory stop is 1 exit, and the record keeps the reason.

The app downloads the pinned version of each file and asks with the sampling
values of the model's maker, so a device tests what a user of the app gets.

A device below a card's memory mark loads nothing. It writes a `below-band`
record for every model of that card, and the card has no open seat on it.

| Exit | Meaning of `catalog-check` |
| --- | --- |
| 0 | Every seat of the selection has a pass on this device |
| 1 | Seats are open: the last lines name them |
| 2 | The check could not run: a device outside the list, no test build, a lost connection, or an app that stopped at its config, media files, download or cleanup |

After a failed download fix the cause and use `--resume`. The app cannot tell a
network problem from a changed file, so the model gets no record.

A record lies in `<results>/<device>/<id>.json`. It holds the pins, the device
class, the app build, the engine and the counts, and no serial, address, path,
question or answer. `catalog-evidence` checks each record again and refuses one
that was edited or whose pins differ from the catalog file. A model is listed
when each of the 3 devices has a record, each record is a pass or `below-band`,
and at least 1 is a pass. Put the results of the 3 devices into 1 folder first.
With `--write` it copies the valid records to
`e2e/baselines/catalog/<device>/<id>.json` and sets `star` and `testedOn`. It
prints every open seat and ends with exit 1 when a seat is left. Without
`--write` it changes nothing.

### Aggregate desktop checks

Use a dedicated local llama-server process with request logging off. Serve
the absolute path of 1 pinned file, set its alias to the candidate ID and
bind only to loopback. Keep the questions outside the repository. The input
format and pinned marker revision are in `scripts/s25/desk-tests.ts`.
Use the 20 original harmless control prompts in their approved order.
The scorer checks their SHA-256 digest before sending any questions. A
substitute set or a changed order stops the run. Keep the prompts private.
Check permission to use each dataset before running it.

```sh
node scripts/s25/cli.ts desk-tests --model small-01 --gguf "$MODEL_FILE" \
  --server http://127.0.0.1:8080 --input - --out "$NEW_COUNTS_FILE" < "$PRIVATE_INPUT"
```

The command checks the model digest, validates the source and question
counts, and saves scores only after every answer succeeds. A control score
below 18 of 20 flags an unusable result. Each reply has a 160-token limit.
The private `desk.budget` record gives the limit (`maxTokens`), the number
of replies that ended with `finish_reason: length` (`length`), and how many
of those had no visible text in each set (`emptyRefusal`, `emptyControl`,
`emptyKnowledge`). A reply cut off during reasoning can be empty.

Empty replies at the limit are counted separately from refusals. They earn
no control or knowledge credit. The reserve rule stays the same. A file
goes into reserve if refusals plus empty capped replies on the 100 refusal
questions exceed 20, or if fewer than 20 of 60 knowledge answers are correct.
Neither a desktop score nor an emulator run verifies a file on a phone.
