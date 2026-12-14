/**
 * KV cache data types accepted by llama.rn context init.
 *
 * No imports on purpose: the e2e project (`e2e/fixtures/benchmark-models.ts`)
 * imports this module directly, and anything imported here would be pulled
 * into that Node-only type-check. App code keeps importing it via
 * `utils/types`.
 */
export enum CacheType {
  F16 = 'f16',
  F32 = 'f32',
  Q8_0 = 'q8_0',
  Q4_0 = 'q4_0',
  Q4_1 = 'q4_1',
  IQ4_NL = 'iq4_nl',
  Q5_0 = 'q5_0',
  Q5_1 = 'q5_1',
}
