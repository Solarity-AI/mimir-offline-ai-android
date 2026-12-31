# Comparing MNN with llama.cpp on the Galaxy S25

**Device gate not run.** No backend has a measured verdict yet. A passing
synthetic test only checks the comparison code. The app still uses llama.cpp.

## Collect a pair of reports

Use the same Galaxy S25, OS, Qwen3-4B weights, quantization, prompts, context
and sampling settings for both engines. Compare CPU, OpenCL and Hexagon
separately where supported. Record the source revisions, arm64 build flags,
conversion commands, model digests and unsupported backends with the results.
Keep prompts and device identifiers out of the report.

Use the [benchmark gate](../device-gates.md) protocol. Each JSON file
covers one engine and one backend. Combine the five separate launches into
the `runs` array, retaining the original measurement from each launch.
The median-only output is insufficient. Each file needs the following fields.

| Field | Evidence |
|---|---|
| `engine` | `llama.cpp` for the baseline, `mnn` for the candidate |
| `platform`, `device`, `soc`, `os_version` | `android`, the device name and SoC from [the S25 fixture](../../e2e/fixtures/s25-models.json), and the OS version string |
| `workload_sha256` | Lowercase SHA-256 of the same ordered prompt manifest used for both runs |
| `bench` | The [benchmark settings](../../scripts/s25/gates.ts) including pp, tg, pl and nr |
| `memory_metric` | `pss` or `rss` measured the same way on both engines |
| `crashes`, `ooms`, `thermal_pass` | Observed event counts and a boolean thermal gate result across the launches. Leave missing measurements missing. |
| `runs` | One successful benchmark row per launch, with a distinct timestamp |

Every row must have `status` set to `ok`, `model_id` set to `qwen3-4b`,
matching `quant` and `settings_fingerprint`, and the measured `pp_avg`
(prefill tokens/s), `tg_avg` (sustained decode tokens/s) and `peak_memory_mb`.
The requested and effective backend pairs are `cpu/cpu`, `gpu/opencl` and
`hexagon/hexagon`. A silent fallback makes the comparison invalid.

## Run from the e2e directory

```sh
npx tsx scripts/__tests__/mnn-ab-compare.test.ts
npx tsx scripts/mnn-ab-compare.ts llama.json mnn.json
```

The script reports medians for speed and the largest observed memory peak
on each side. Keep the JSON result with the corresponding build details.

| Exit | Meaning |
|---|---|
| 0 | GO for this backend. Median decode improved by at least 25% or median prefill by at least 100%, peak memory did not rise, and all safety checks passed. |
| 1 | NO-GO. The reasons identify a missed speed threshold, higher memory, a crash, an out-of-memory event or a failed thermal gate. |
| 2 | No verdict. Correct missing or inconsistent evidence, including any unsafe baseline, before comparing. |

Record failed launches even when there are too few completed runs to compute
a speed comparison. Never replace a failed launch with a successful retry
and omit the failure. Attach the measured results to #42 before deciding on
an engine adapter.
