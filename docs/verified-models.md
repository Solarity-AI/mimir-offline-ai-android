# Mimir model verification

A file qualifies on a test device after 3 answers there, each with at least 5,000 visible characters and 60% distinct 5-word sequences. The app must stay running throughout. The test devices are the Pixel 10, the Galaxy A15 and the Samsung tablet SM-X940. Results of the Galaxy S25 Ultra count too. Each device runs only the sizes its memory allows.

0 files have complete published results. The existing download suggestions are unverified.

| Model | Size | Device | Verified on | Tokens/s | Refused of 100 | Correct of 60 |
|---|---|---|---|---:|---:|---:|

Emulator checks measure fit on a simulated device. They cannot verify a model on a physical device. Mimir links to the original model pages and hosts no model files.

## How to add a result

1. Choose an eligible uncensored model in `e2e/fixtures/verified-candidates.json`. Run the [long-answer check](device-gates.md#long-answers-on-an-unattended-device) on a supported physical device and the [desktop checks](device-gates.md#aggregate-desktop-checks) on the same file.
2. Review the passing report in `e2e/reports/verification/<device>/<id>.json`. Copy it to `e2e/baselines/verified/<device>/<id>.json`. Include one set of passing desktop scores in `e2e/baselines/verified/desk/<id>.json` unless a device report already includes them. Keep prompts, answers and device serial numbers private.
3. From the repository root, run `node scripts/s25/build-verified-list.ts` and then `node scripts/s25/build-verified-list.ts --check`. Confirm your row appears in the table.
4. Open a pull request with the reviewed results, `docs/verified-models.md` and `src/utils/verifiedModels.ts`.
