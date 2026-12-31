# Galaxy S25 speculative decoding comparisons

No measured pairs have been recorded. A passing comparison qualifies a pair for
device review. It does not publish a draft or change the model catalog.

## Collect the two reports

Use the same Galaxy S25, Android build, app, target file, prompts, sampling
parameters, backend and cache conditions for both runs. Pin the model revisions.
Run the engagement and width-mismatch checks in
[`speculative.spec.ts`](../../e2e/specs/features/speculative.spec.ts) and the
[paired check](../../e2e/specs/features/speculative-paired.spec.ts). Keep skipped
checks unverified. Never exclude crashes, fallback runs or out-of-memory events.

The specs show draft counts and timing in the footer. They do not write these
reports. Record the following fields in two local JSON objects, one with
speculative decoding disabled and one with the paired draft enabled. Use the
native counters and unrounded timings. Keep prompts, transcripts, device
identifiers and local paths out of both reports.

| Field | Value |
|---|---|
| `device` | `galaxy-s25-sm8750` from the [device fixture](../../e2e/fixtures/s25-models.json) |
| `build`, `settings_fingerprint` | Build identifier and fingerprint of settings shared across the pair, excluding the draft toggle and draft file |
| `workload_sha256` | Lowercase digest of the same ordered input set and generation limits |
| `effective_backend` | Observed `cpu`, `opencl`, `hexagon`, `cpu+opencl-partial` or `cpu+hexagon-partial` |
| `target`, `target_bytes` | Target GGUF filename and exact size in bytes |
| `draft`, `draft_bytes` | JSON null and zero for the baseline, or draft GGUF filename and size in bytes |
| `crashes`, `ooms` | Counts from the run, including explicit zeros |
| `runs` | Five completed passes per report, matching the [S25 pass count](../../scripts/s25/gates.ts) |

Each pass has `status` set to `ok`, a distinct ISO `timestamp`, positive
`peak_rss_mb` and `tokens_per_second` (from `timings.predicted_per_second`),
and nonnegative integer `draft_tokens` and `draft_tokens_accepted`. Record
both counters as zero for the verified draft-off control.

## Compare

Run from the repository root.

```sh
cd e2e
yarn tsx scripts/speculative-compare.ts off.json on.json
yarn tsx --test scripts/__tests__/speculative-compare.test.ts
```

Exit 0 requires at least one accepted draft token on every paired pass,
a strictly higher median decode rate and no crash or OOM on either side.
Exit 1 reports failed gates. Exit 2 means the input is unreadable, incomplete
or incomparable. Acceptance is the sum accepted divided by the sum proposed.
Speedup is the change in the median decode rate divided by the baseline median.

## Device results

Record only physical runs below. Include the gate report and verify the peak
resident memory against the target device's budget before enabling a pair.

| Target | Draft | Total bytes | Accepted % | Off tok/s | On tok/s | Speedup % | Peak RSS MB off / on | Verdict | Evidence |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
