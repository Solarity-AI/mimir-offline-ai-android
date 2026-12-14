# GPU prompt crash (upstream #964) on the Mimir fork build

Investigation for [#21](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/21).

Product: Mimir, repo [Solarity-AI/mimir-offline-ai-android](https://github.com/Solarity-AI/mimir-offline-ai-android), a fork of PocketPal AI. The Android package id is still `com.pocketpalai`, so the device commands below use it.

Upstream report: [a-ghorbani/pocketpal-ai#964](https://github.com/a-ghorbani/pocketpal-ai/issues/964).

Status: code-level only. No device was available, so nothing here has been reproduced. Every device step is written so the S25 gate can run it later.

## Part 1. For people (3-minute read)

### 1.1 The answer in one picture

```mermaid
flowchart LR
  A[Settings shows CPU<br/>devices unset<br/>GPU layers 99] -->|upstream 1.17.3 to 1.19.0| B[llama.rn default devices<br/>OpenCL GPU, Hexagon excluded]
  B --> C[Adreno 750 runs every layer]
  C -->|first prompt batch| D[new OpenCL prefill path<br/>from llama.cpp b10829]
  D --> E[native abort, app closes]
  A -.->|fork: upstream #966| F[forced to CPU, 0 layers]
  G[User picks GPU OpenCL] --> C
```

| Question | Answer | Confidence |
| --- | --- | --- |
| Why did the reporter crash? | The app showed CPU but sent no device, so all layers ran on the Adreno 750 GPU | High (code read) |
| What broke in 1.17.3? | The engine, not the app: llama.cpp OpenCL paths new in b10829 | Medium |
| Does the fork hit it? | Not by that path, since #966 forces CPU; an explicit GPU pick may still hit it | Medium |
| Code change now? | No: nothing reproduces, and a broad GPU denial would also drop phones that pass | Decided |
| Biggest fork-only finding | The fork APK ships the unpatched llama.rn native core | High (binary check) |

### 1.2 How a load picks its backend

```mermaid
flowchart TD
  S[contextInitParams<br/>devices, n_gpu_layers, flash_attn_type] --> R[resolveDeviceSelection]
  R -->|Android, unset or CPU| CPU[devices CPU, 0 layers]
  R -->|GPU name| GPU[devices Adreno, 99 layers]
  R -->|HTP name| HTP[one discovered HTP session]
  CPU --> J[llama.rn JSI configureBackendDevices]
  GPU --> J
  HTP --> J
  J -->|CPU requested| J1[empty device list: CPU only]
  J -->|named device| J2[that device]
  J -->|nothing usable| J3[default list: GPUs, Hexagon excluded]
```

| Step | Where |
| --- | --- |
| Default GPU layers is 99 | `src/utils/contextInitParamsVersions.ts:41`, `:226` |
| Android flash attention default is off | `src/utils/contextInitParamsVersions.ts:232` |
| GPU option: 99 layers, flash attention off only | `src/utils/deviceSelection.ts:155-157` |
| GPU option label says "Only for Q4_0/Q6_K models" but nothing enforces it | `src/utils/deviceSelection.ts:153` |
| Unset or CPU becomes CPU with 0 layers | `src/utils/deviceSelection.ts:48-60` (upstream #966) |
| Load params, then device resolution | `src/store/ModelStore.ts:653-667`, `:713` |
| The single text-model `initLlama` | `src/store/ModelStore.ts:2530` |
| Default devices skip Hexagon | llama.rn `cpp/jsi/RNLlamaJSI.cpp:79-86` |
| Explicit CPU gives a CPU-only list | llama.rn `cpp/jsi/RNLlamaJSI.cpp:473`, `:483` |
| Unset devices take the default list | llama.rn `cpp/jsi/RNLlamaJSI.cpp:524` |

### 1.3 What the report says, rebuilt

| Report fact | What it implies |
| --- | --- |
| OnePlus Ace 3 Pro | Snapdragon 8 Gen 3, Adreno 750: ggml calls it `A7X` (ggml-opencl.cpp:295-297) |
| Qwen3.5-2B Q4_K_M, built-in | Hybrid Gated DeltaNet model; Q4_K weights plus some Q6_K |
| Crash about 1 s after send | First prompt batch or first decoded token, not load |
| GPU layers 99 crashes, 0 works | Crash needs weights on the GPU device |
| Screenshot: CPU selected | Unset devices displayed as CPU (the bug #966 fixed) |
| 1.17.2 fine, 1.17.3 to 1.19.0 crash | Regression window is llama.rn rc.1 to rc.3 |

The app sent the same load in 1.17.2, 1.17.3 and 1.19.0: unset devices and 99 layers.

Upstream #907, also in 1.17.3, only rewrites `HTP` selections.

llama.rn rc.3 changed only the explicit-CPU branch of device selection, so an unset selection reached the OpenCL GPU in both versions.

So the 1.17.3 regression is in the native engine: llama.rn 0.13.0-rc.3, which moved llama.cpp from b10588 to b10829 ([upstream #901](https://github.com/a-ghorbani/pocketpal-ai/pull/901)).

### 1.4 Hypotheses, most likely first

| # | Hypothesis | For and against |
| --- | --- | --- |
| H1 | A prefill OpenCL path that rc.3 turned on by default faults on Adreno 750 with this model | For: it fits the window, the GPU-only trigger and the timing. Against: a Galaxy S23 (Adreno 740, also A7X) passed a qwen35 Q4_K_M GPU smoke on rc.9 |
| H1a | The A7X f32 GEMM bypass ([llama.cpp c841aeeb8](https://github.com/ggml-org/llama.cpp/commit/c841aeeb8)) | Only on A7X, only for batches over 8 tokens, so prompts only. Qwen3.5's GDN `ssm_alpha`/`ssm_beta` are F32 matmuls (ggml-opencl.cpp:31152-31168) |
| H1b | New q4_K/q6_K noshuffle prefill GEMMs ([llama.cpp 95ef7fc16](https://github.com/ggml-org/llama.cpp/commit/95ef7fc16), [d03efa5d5](https://github.com/ggml-org/llama.cpp/commit/d03efa5d5)) | Q4_K_M is mostly these types. Paths over 8 tokens first run at the prompt: warmup decodes only 2 tokens |
| H2 | Adreno 830 (S25) twin: Q6_K tiled GEMM with an invalid work-group size ([llama.cpp #31485](https://github.com/ggml-org/llama.cpp/pull/31485), still open) | S25-specific. On A8X with integer dot, most q6_K prefill takes dense dp4a (ggml-opencl.cpp:28190), so only the leftover shapes are exposed |
| H3 | It is fixed between rc.5 and rc.11, so the fork is clean | For: the S23 rc.9 pass. Against: a second user wrote "it crashes on snapdragon 8 gen 3 too" on 2026-11-17 ([upstream #1049](https://github.com/a-ghorbani/pocketpal-ai/pull/1049)), without saying load or prompt |

### 1.5 Ruled out

| Candidate | Why not |
| --- | --- |
| Hexagon NPU | Excluded from the default list in rc.1, rc.3, rc.5 and rc.11; 0 GPU layers fixing it ties the crash to layer offload |
| App-side load params | Identical in 1.17.2, 1.17.3 and 1.19.0 (git show of each tag) |
| CPU repack buffers (rc.3 CPU change) | The working 0-layer run uses the same CPU path |
| Flash-attention lazy kernel build | Android defaults to off; A7X declines the crashing mixed-type variants (ggml-opencl.cpp:12247) |
| q4_K MUL_MAT+GLU fusion | Decode only, one token (ggml-opencl.cpp:10695) |
| xmem SDPA and DK256 image KQ | Opt-in env switches, off by default (ggml-opencl.cpp:21949, :30899) |
| Large-buffer rejection ([#1110](https://github.com/a-ghorbani/pocketpal-ai/issues/1110)) | Crashes at load on Adreno 730; the env switch predates 1.17.2 |
| Integer-dot kernels ([#1049](https://github.com/a-ghorbani/pocketpal-ai/pull/1049)) | Crashes at load; Adreno 750 has integer dot |
| Out of memory | 16 GB phone, model about 1.3 GB |

### 1.6 Fork-only finding: the APK ships the unpatched native core

| Fact | Evidence |
| --- | --- |
| Fork CI and release build llama.rn from prebuilts | `.github/workflows/android-build.yml:32`, `.github/workflows/release.yml:43` |
| Upstream v1.25.1 builds from source and fails CI otherwise | upstream `.github/workflows/ci.yml:296-297` |
| 7 core `librnllama_*.so` in the APK are byte-identical to the npm prebuilts | `cmp` of a local prod debug APK against `node_modules` |
| None has the patch marker `rnllama_patch_abort_v3` | `strings` count 0 in all 7; required by `scripts/android-payload-manifest.json` |
| The APK checked predates the fork-setup merge (#50), which changed no native or llama.rn build input | `git diff` of `android/app/build.gradle`: a test-classpath exclusion only |
| The #1117 large-buffer fix is absent | No "compiler rejects" message in the OpenCL core |
| The patched JNI glue links against that unpatched core | llama.rn `android/src/main/CMakeLists.txt:104-112` |

Effect 1: the fixes for Adreno 730 and 6xx GPU-load crashes ([#1049](https://github.com/a-ghorbani/pocketpal-ai/pull/1049), [#1117](https://github.com/a-ghorbani/pocketpal-ai/pull/1117)) do not ship in the fork, although both `llamarn-opencl-*-gate` tests pass. Those tests read patched sources that the build never compiles.

Effect 2: the release-during-completion fix ([#955](https://github.com/a-ghorbani/pocketpal-ai/pull/955)) is half-shipped. The JNI glue sets `releasing`, but the abort callback that reads it lives in the unpatched core.

Memory layout is safe: the context is allocated in the JNI glue with the patched size (llama.rn `cpp/jsi/RNLlamaJSI.cpp:719`), and the new fields are trailing atomics.

None of this explains #964 on an Adreno 750, but it changes what "the fork build" means for every OpenCL crash.

### 1.7 What already contains it in the fork

| Guard | Covers | Gap |
| --- | --- | --- |
| #966 device resolution (on `main`) | The reporter's exact path | An explicit GPU pick still reaches OpenCL |
| Backend ladder, [#8](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/8) (branch) | Init errors fall back to CPU | A native crash is not an init error |
| Load sentinel, [#10](https://github.com/Solarity-AI/mimir-offline-ai-android/issues/10) (branch) | A death after load, before the first token, with CRASH_NATIVE or CRASH quarantines OpenCL for that model and device build | `exit(1)` (EXIT_SELF) in the loaded phase is not quarantined |
| Vision projector | none | `use_gpu: !no_gpu_devices` (`src/store/ModelStore.ts:2557`) ignores a CPU selection |

With #8 and #10 merged, a #964-type crash costs one crash per model and device build, and the next load runs on CPU.

### 1.8 Recommendation

1. No code change in this PR. The issue asks for a rule only if the crash reproduces, and a denial for every A7X phone with a hybrid model would also take the GPU away from phones that pass (the S23).

2. Run the device experiments in section 2.3 on the S25, and on one Adreno 7xx phone (8 Gen 2 or 8 Gen 3) if one can be borrowed. The S25 is Adreno 830, so it cannot exercise the A7X-only branch.

3. If an env switch fixes it (experiment E4), ship that switch as a default in `MainApplication.kt` next to line 57: the GPU stays on and nothing else changes.

4. If no switch fixes it, add a ladder rule (section 2.5) with a regression test.

5. Separately, and higher priority than #964: make the fork APK ship the patched core (section 2.6).

### 1.9 Agent plan at a glance

```text
1. Install the prod debug APK built from main, as CI builds it (prebuilt llama.rn).
2. Start the logcat capture (E0) before every run.
3. E1: CPU selected, Qwen3.5-2B Q4_K_M, send the test prompt: expect no crash.
4. E2: GPU (OpenCL), 99 layers, same prompt; then Q4_0 and Qwen3-1.7B controls.
5. If E2 crashes, retry with micro-batch 8 to tell prefill from decode.
6. E3: bench harness on the e2e flavor to log which device got the layers.
7. E4: one ggml env switch per run through the wrap property.
8. Read the result in the decision table (section 2.4).
9. Ship a default switch or a ladder rule with a test, under #21.
10. File the 4 follow-ups in section 2.6, the native-core build first.
```

### 1.10 Review points

1. Doc only, no denylist rule: the crash is not reproduced, and a broad rule would also take the GPU from phones that pass.

2. The unpatched native core in the APK (section 1.6) matters more than #964: it needs a decision on building llama.rn from source in CI.

3. The S25 (Adreno 830) cannot test the Adreno 7xx-only lead (H1a); an 8 Gen 2 or 8 Gen 3 phone is needed for that.

4. If an env switch fixes it, prefer shipping that switch as a default over a ladder rule: the GPU stays on.

5. #964 is still open upstream, so this doc says "likely contained", not "fixed".

## Part 2. For agents: everything needed to finish this

### 2.1 Evidence index

Repo paths are relative to the repo root. llama.rn paths are inside the installed package `node_modules/llama.rn` at 0.13.0-rc.11 (llama.cpp b12292, commit af6b524, `src/version.ts`).

| Fact | Location |
| --- | --- |
| Android GPU option: 99 layers, flash attention off only | `src/utils/deviceSelection.ts:150-160` |
| Unset or CPU becomes CPU with 0 layers | `src/utils/deviceSelection.ts:48-60` |
| Default GPU layers 99 | `src/utils/contextInitParamsVersions.ts:41` |
| Defaults: ctx 2048, batch 512, ubatch 512, KV f16, flash attention off | `src/utils/contextInitParamsVersions.ts:220-232` |
| Stored flash attention passes unchanged to every backend | `src/store/ModelStore.ts:653-662` |
| Device resolution applied before init | `src/store/ModelStore.ts:713` |
| Text-model init (only caller besides the e2e bench) | `src/store/ModelStore.ts:2530` |
| Vision projector GPU flag | `src/store/ModelStore.ts:2557` |
| Large-buffer and Hexagon env set before native load | `android/app/src/main/java/com/pocketpalai/MainApplication.kt:57-58` |
| Prebuilt native build in CI and release | `.github/workflows/android-build.yml:32`, `.github/workflows/release.yml:43` |
| Package says build from source by default | llama.rn `android/gradle.properties:9` |
| Gate tests read patched sources only | `scripts/__tests__/llamarn-opencl-integer-dot-gate.test.ts`, `scripts/__tests__/llamarn-opencl-large-buffer-gate.test.ts` |
| Payload checker, run by no workflow on `main` | `scripts/verify-android-payload.js`, `scripts/android-payload-manifest.json` |
| Adreno generation from device name | llama.rn `vendor/llama.cpp/ggml/src/ggml-opencl/ggml-opencl.cpp:295-310` |
| `CL_CHECK` logs, then asserts (SIGABRT) | same file `:63-71` |
| Lazy flash-attention builds; `fatal` builds call `exit(1)` | same file `:481`, `:1560` |
| A7X f32 bypass for batches over 8 tokens | same file `:31147-31163` |
| GDN F32 projections named in the f32 path | same file `:31168` |
| A7X q4_K/q6_K lm_head kept on CPU | same file `:12048-12058` |
| q6_K dense dp4a prefill condition | same file `:28190` |
| q6_K transpose with a fixed `{1, 16}` local size | same file `:28279` |
| Op filter switch declines matching ops | same file `:9040`, `:11727` |
| Warmup decode on load (2 tokens) | llama.rn `cpp/jsi/JSIParams.cpp:315`, `vendor/llama.cpp/common/common.cpp:1513` |
| ggml logs go to stderr, not logcat | llama.rn `vendor/llama.cpp/src/llama-impl.cpp:84-89` |
| Crash sentinel verdicts | branch `feat/10-crash-sentinel`, `src/services/capability/sentinel.ts` (`classifyLeftover`) |
| Ladder never second-guesses the user's own pick | branch `feat/8-capability-broker`, `src/services/capability/ladder.ts` (`fallbackDenial`) |

Upstream timeline:

| Date | Event |
| --- | --- |
| 2026-05-12 | [#699](https://github.com/a-ghorbani/pocketpal-ai/pull/699) sets the Adreno large-buffer env at start-up |
| 2026-09-10 | [#901](https://github.com/a-ghorbani/pocketpal-ai/pull/901) llama.rn rc.1 to rc.3 (in 1.17.3) |
| 2026-10-07 | [#964](https://github.com/a-ghorbani/pocketpal-ai/issues/964) filed on 1.19.0 (llama.rn rc.5) |
| 2026-10-12 | [#966](https://github.com/a-ghorbani/pocketpal-ai/pull/966) honors CPU selection (in 1.20.0); #964 stays open |
| 2026-11-09 | [#1049](https://github.com/a-ghorbani/pocketpal-ai/pull/1049) merged; its evidence shows an S23 qwen35 Q4_K_M GPU smoke passing on rc.9 |
| 2026-11-17 | Comment on #1049: "it crashes on snapdragon 8 gen 3 too" |
| 2026-11-30 | [#1117](https://github.com/a-ghorbani/pocketpal-ai/pull/1117) large-buffer fix (patch only) |

### 2.2 Build to test with

Use the APK the fork actually ships: a prod build with `ORG_GRADLE_PROJECT_rnllamaBuildFromSource=false`, as in the README. A from-source build is a different engine.

For env switches (E4) the APK must be debuggable: `assembleProdDebug`.

For the benchmark harness (E3) install the e2e flavor (`com.pocketpalai.e2e`), built the same way.

Models: `Qwen_Qwen3.5-2B-Q4_K_M.gguf` (the report's model), `Qwen_Qwen3.5-2B-Q4_0.gguf` (control), `Qwen_Qwen3-1.7B-Q4_K_M.gguf` (non-hybrid control). All three are in `e2e/fixtures/benchmark-models.ts` (ids `qwen3.5-2b` and `qwen3-1.7b`).

### 2.3 Device experiments

Every command is from a PC with `adb` and one phone attached. None has been run.

**E0. Capture setup (every run).**

```bash
adb logcat -c
adb logcat -v threadtime > e964-logcat.txt
```

Leave the second command running in its own terminal. After the crash:

```bash
adb logcat -b crash -d > e964-crash.txt
adb shell dumpsys activity exit-info com.pocketpalai > e964-exit-info.txt
```

| Seen | Meaning |
| --- | --- |
| `signal 6 (SIGABRT)` and exit reason `CRASH_NATIVE` | `CL_CHECK` or `GGML_ASSERT` failed: a kernel launch or an unsupported op |
| `signal 11` or `signal 7` | Driver or kernel memory fault |
| exit reason `EXIT_SELF`, status 1 | A fatal kernel build (`exit(1)`), e.g. a lazy flash-attention program |
| `ggml-hex` lines | Hexagon was involved after all: H1 and H2 are wrong |

The core library is stripped, so backtraces show offsets. Record the frame offsets inside `librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so` anyway.

**E1. Fork default path (proves the #966 containment).**

1. Settings, Device Selection: leave CPU selected and set layers to 99 if the slider allows it.

2. Load Qwen3.5-2B Q4_K_M and send: `Write three sentences about the sea and the moon, please.`

3. Expected: reply on CPU, no crash. In E3's log a `CPU` device and no `GPUOpenCL` line.

**E2. Explicit GPU repro.**

1. Settings: GPU (OpenCL), layers 99, flash attention off, KV cache F16, context 2048, batch 512, micro-batch 512.

2. Load Qwen3.5-2B Q4_K_M, send the prompt from E1, and time to the crash.

3. Repeat with Qwen3.5-2B Q4_0 and with Qwen3-1.7B Q4_K_M. Add `BENCH_MODELS=qwen3.5-2b,qwen3-1.7b` in E3 to cover the same cells.

4. Repeat the crashing case with the micro-batch at its lowest value (8 if allowed). If that stops the crash, it is a prefill path over 8 tokens (H1a or H1b).

**E3. Which device got the layers (harness, captures native logs in-app).**

```bash
BENCH_TIER=full BENCH_MODELS=qwen3.5-2b BENCH_QUANTS=q4_k_m,q4_0 yarn build:bench-config --push
adb shell am start -a android.intent.action.VIEW -d 'pocketpal://e2e/benchmark' -p com.pocketpalai.e2e
```

Tap "Run benchmark matrix", wait for the status to read complete (or for the app to die), then:

```bash
adb pull /sdcard/Android/data/com.pocketpalai.e2e/files/
```

The report carries the OpenCL device name, `adreno_gen`, the offloaded layer count and the backend that ran (parsed by `src/__automation__/logSignals.ts`). A GPU cell that ends the app is the repro.

**E4. Bisect with ggml env switches (debuggable APK only).**

Android's `wrap.<package>` property prefixes the app's start command. It is the documented way to pass env vars to a debuggable app. `logwrapper` also sends native stdout and stderr, including every ggml log line, to logcat.

```bash
adb shell setprop wrap.com.pocketpalai '"GGML_OPENCL_A7X_F32_LM_BYPASS=0 logwrapper"'
adb shell am force-stop com.pocketpalai
```

Then repeat E2 step 2. Clear the property afterwards:

```bash
adb shell setprop wrap.com.pocketpalai '""'
```

If no ggml lines appear in logcat, the wrap did not take. Fallback: a local experiment build with extra `Os.setenv(...)` lines next to `MainApplication.kt:57`, never committed.

Each switch's default and polarity, read from the shipped source:

| Switch | Default on A7X and A8X | Value that changes it |
| --- | --- | --- |
| `GGML_OPENCL_A7X_F32_LM_BYPASS` | Bypass on (A7X only) (`:31151-31152`) | `0` turns it off |
| `GGML_OPENCL_Q4K_DENSE_DP4A` | Off: on by default only for X2E (`:27482-27490`) | `1` turns it on |
| `GGML_OPENCL_Q6K_DENSE_DP4A` | On: off only for X1E (`:28180-28183`) | `0` turns it off |
| `GGML_OPENCL_DISABLE_FUSION` | Fusion on (`:9292`) | Any value turns fusion off |
| `GGML_OPENCL_OPFILTER` | Unset (`:9040`) | Case-insensitive regex, full match on the op name; matches run on CPU (`:11727`) |

Runs, one switch per run:

| Switch | Tests | What the result means |
| --- | --- | --- |
| `GGML_OPENCL_A7X_F32_LM_BYPASS=0` | H1a (Adreno 7xx only; does nothing on S25) | Crash stops: the bypass is the cause; ship `0` as a default |
| `GGML_OPENCL_OPFILTER=GATED_DELTA_NET` | GDN op on GPU | Crash stops: rule for hybrid models on that GPU |
| `GGML_OPENCL_OPFILTER=SSM_CONV` | Hybrid conv op on GPU | Crash stops: rule for hybrid models on that GPU |
| `GGML_OPENCL_Q4K_DENSE_DP4A=1` | Moves q4_K prefill off the default noshuffle GEMM onto dense dp4a (H1b) | Crash stops: the default q4_K prefill path is the cause; ship `1` as a default |
| `GGML_OPENCL_Q6K_DENSE_DP4A=0` | Forces q6_K prefill onto the tiled GEMM and transpose (H2, S25) | Crash appears where E2 passed: H2 confirmed; keep the default and never set `0` |
| `GGML_OPENCL_DISABLE_FUSION=1` | Decode fusion (if it dies after the first token) | Crash stops: ship this switch as a default |
| `GGML_OPENCL_OPFILTER=MUL_MAT` | Any matmul (coarse) | Crash stops: narrow down with the rows above |

Use one op name per run: the wrap property runs through the device shell, so a `|` in the value would be read as a pipe.

`GGML_OPENCL_ADRENO_USE_LARGE_BUFFER` cannot be cleared this way: `MainApplication.kt:57` overwrites it.

In the E4 logcat, search for `ggml_opencl: ` followed by `error <code> at`. Codes: -54 invalid work-group size (H2), -5 out of resources, -4 allocation failure, -36 invalid queue (GPU fault).

**E5. Sentinel check (after #8 and #10 merge).**

Repeat the crashing E2 case once, start the app again, load the same model: it should load on CPU, and the quarantine list should hold an `opencl` entry with reason `native-crash`.

### 2.4 Decision table

| Result | Action |
| --- | --- |
| E2 does not crash on any phone | Close #21 as not reproduced on the fork engine; keep #8 and #10 as the net |
| E2 crashes, an E4 switch fixes it | Set that switch in `MainApplication.kt` beside line 57, scoped by its own ggml gate; add a JVM test that the value is set |
| E2 crashes, no switch fixes it | Ladder rule (section 2.5) for that Adreno generation and architecture, with a Jest test |
| E2 crashes with `ggml-hex` lines | Reopen the hypotheses: Hexagon is involved |
| E5 does not quarantine | Fix the sentinel under #10 |

### 2.5 Ladder rule spec (only if E2 reproduces and no switch fixes it)

Files: `src/services/capability/types.ts`, `src/services/capability/ladder.ts`, `src/services/capability/__tests__/ladder.test.ts` (from #8).

1. Add `DenyReason` value `'known-gpu-crash'`.

2. Add a pure table `KNOWN_GPU_CRASHES: Array<{gpuName: RegExp; architecture: string; reason: string}>`, seeded only with the reproduced pair, e.g. `{gpuName: /Adreno \(TM\) 750/, architecture: 'qwen35', reason: 'upstream #964'}`.

3. The capability report gains `openclDeviceName` (from `getBackendDevicesInfo`), and the ladder request gains `architecture` (the GGUF `general.architecture` the model store already reads).

4. Unlike `fallbackDenial`, this check also applies to the user's own OpenCL pick: on a match, deny OpenCL and fall to the next rung.

5. Tests: the matching pair skips OpenCL even when preferred; a different GPU or architecture keeps OpenCL; CPU is always last.

### 2.6 Follow-up issues to file (not done here)

| Issue | Content |
| --- | --- |
| Ship the patched llama.rn core | Build from source in `android-build.yml` and `release.yml` (as upstream does, with the Hexagon SDK step; see upstream [#858](https://github.com/a-ghorbani/pocketpal-ai/issues/858)), or publish patched prebuilts. Then run `scripts/verify-android-payload.js` in CI |
| Vision projector honors CPU | `use_gpu` follows the resolved device selection, not `no_gpu_devices` (`src/store/ModelStore.ts:2557`) |
| Sentinel and `exit(1)` | Count EXIT_SELF in the loaded phase as a crash when no token arrived (#10) |
| Clamp flash attention for OpenCL | Send `off` when the resolved backend is OpenCL, whatever value is stored (`src/store/ModelStore.ts:653`) |
