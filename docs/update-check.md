# Check a Mimir update on Android

Use a dedicated Pixel 10, Galaxy A15 or Galaxy Tab SM-X940 with synthetic data only. The recorder reads the current screen, including text in other visible windows. Close other apps and hide notifications. Never use a personal device.

## Prepare two releases

1. Use Node 22.21 or newer and Android platform tools on the host. Connect one approved device by USB. Set `ANDROID_SERIAL` to the selected device in both terminals. Keep it private.
2. Get consecutive patch releases and their SHA-256 files from [Releases](https://github.com/Solarity-AI/mimir-offline-ai-android/releases). Check both APKs against the published hashes. The example uses v0.1.20 and v0.1.21.
3. Start on the older release. Use a device that can take the update without downgrading, clearing data or uninstalling. Check that no automatic update will intervene.
4. Download one local model that can follow short instructions. Load it, enable airplane mode, turn off Wi-Fi and disconnect any other network. Leave the device offline throughout the check. Open an empty chat.

## Record the update

Run from the checkout root. Use a new output file for each run.

```sh
node scripts/s25/record-update.ts v0.1.20 v0.1.21 > update-result.json
```

1. Send the exact prompt shown in the terminal. Wait for the model to answer with just the number. Hide the keyboard, leave the question and answer visible and press Enter.
2. When the recorder asks for the update, install the second APK from the other terminal. Keep the same device, Android user and app data.

   ```sh
   adb -s "$ANDROID_SERIAL" install -r mimir-v0.1.21-arm64.apk
   ```

3. Open Mimir. Reopen the original chat and load the same local model if needed. Do not retype the exchange, restore a backup, import or download a model. Check that the model file is still listed. Leave both messages visible and press Enter.
4. Send the new prompt in that chat. Wait for the exact answer. Hide the keyboard and keep both exchanges visible before pressing Enter.

Only a zero exit with a complete JSON report counts. A failed check can mean a missing chat, a model that answered differently or an unreadable screen. Record the failed step. Never publish terminal logs, screenshots or raw device output.

## What to report

Attach the resulting JSON to the test issue with the two published APK hashes and a note confirming the original model remained available without a download. The recorder reports the device class, release tags and checks. It excludes the serial, timestamps, model name and chat text.

The recorder compares package versions, app ID and installation times. It checks the same visible model label, the saved exchange and a new reply. Airplane mode and Wi-Fi are sampled at each checkpoint. This check cannot verify model file contents, APK signatures or continuous network isolation. One run covers one chat and model on that release pair. The procedure alone does not establish [update preservation](what-is-proven.md).
