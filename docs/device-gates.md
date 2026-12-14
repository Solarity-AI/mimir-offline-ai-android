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

Gate sets for `--gates`:

- `all`: every gate (the default).

- `mvp`: every gate except `benchmark`.

- `bench`: `models` and `benchmark`.

- A comma list of gate ids, for example `cycles,lifecycle`.

Any gate that loads a model also runs `models` first.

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

- `S25_APP_ID` overrides the app id. The default is `com.solarityai.pocketpalhardened.e2e`.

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

- Crashes come from `adb logcat -b crash`. Only this app's crash blocks are kept.

## GitHub Actions

`.github/workflows/device-gates.yml` runs the same script on the self-hosted runner labelled `s25-host`. It runs only when started by hand, from this repository, and it uses no secrets.

1. The runner host must reach the phone with adb. Set `ANDROID_SERIAL` in the runner's environment when adb sees more than one device.

2. Start the workflow from the Actions tab. Pick the gates and the APK source: `installed`, `artifact` (a run id and an artifact name) or `url` (an https link).

3. The report is in the run summary and in the `s25-gate-report` artifact.
