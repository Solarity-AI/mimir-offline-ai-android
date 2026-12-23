import {
  applyMemoryChanges,
  BACKEND_SCRATCH_BYTES,
  cleanMappedWeightBytes,
  MemoryPlanInput,
  memoryBackendFor,
  parseGGUFMetadata,
  PLAN_MIN_CTX,
  PLAN_RESERVE_FLOOR_BYTES,
  planLoad,
  planPeakTerms,
  BACKGROUND_EVICTABLE_SHARE,
} from '../memoryEstimator';
import {GGUFMetadata} from '../types';
import {ggufFileSize, ggufMetadata} from '../../../jest/fixtures/ggufMemory';

const GB = 1e9;
const MiB = 1024 * 1024;

// Llama 3.1 8B's published header values; its Q4_K_M file is ~4.9 GB.
const llama8b = parseGGUFMetadata({
  'general.architecture': 'llama',
  'llama.block_count': '32',
  'llama.embedding_length': '4096',
  'llama.attention.head_count': '32',
  'llama.attention.head_count_kv': '8',
  'llama.feed_forward_length': '14336',
  'llama.vocab_size': '128256',
}) as GGUFMetadata;

const fixture = (name: Parameters<typeof ggufFileSize>[0]) => ({
  weightsBytes: ggufFileSize(name),
  metadata: parseGGUFMetadata(ggufMetadata(name)),
});

const models = {
  '1B': fixture('gemma-3-1b-it-Q4_K_M'),
  '4B': fixture('Qwen_Qwen3-4B-Q4_K_M'),
  '8B': {weightsBytes: 4_920_734_016, metadata: llama8b},
};

const configs = {
  // Android's default: mmap off, repack on, CPU.
  cpu: {useMmap: false, repack: true, backend: 'cpu', nGpuLayers: 0},
  'cpu+mmap': {useMmap: true, repack: true, backend: 'cpu', nGpuLayers: 0},
  gpu: {useMmap: true, repack: false, backend: 'gpu', nGpuLayers: 99},
} as const;

const input = (
  model: keyof typeof models,
  nCtx: number,
  budgetGb: number,
  config: keyof typeof configs,
  extra: Partial<MemoryPlanInput> = {},
): MemoryPlanInput => ({
  ...models[model],
  nCtx,
  kvType: 'f16',
  ...configs[config],
  budgetBytes: budgetGb * GB,
  ...extra,
});

const sum = (terms: Record<string, number>) =>
  Object.values(terms).reduce((a, b) => a + b, 0);

describe('planLoad', () => {
  describe.each(['1B', '4B', '8B'] as const)('%s', model => {
    it.each([
      // [ctx, budget GB, config, verdict, changes]
      [4096, 8, 'cpu', 'admit', []],
      [8192, 8, 'cpu', 'admit', []],
      [4096, 12, 'cpu', 'admit', []],
      [8192, 12, 'cpu', 'admit', []],
      [4096, 12, 'cpu+mmap', 'admit', []],
      [8192, 12, 'cpu+mmap', 'admit', []],
      [4096, 8, 'gpu', 'admit', []],
      [8192, 8, 'gpu', 'admit', []],
      [4096, 12, 'gpu', 'admit', []],
      [8192, 12, 'gpu', 'admit', []],
    ] as const)(
      'at %i ctx on %i GB with %s: %s',
      (nCtx, budgetGb, config, kind, changes) => {
        const verdict = planLoad(input(model, nCtx, budgetGb, config));

        expect(verdict).toEqual({
          kind,
          peakBytes: sum(planPeakTerms(input(model, nCtx, budgetGb, config))),
          ...(changes.length > 0 && {changes}),
        });
        expect(verdict.peakBytes).toBeLessThanOrEqual(budgetGb * GB);
      },
    );
  });

  it.each([
    ['1B', 4096, 'admit', undefined],
    ['1B', 8192, 'admit', undefined],
    ['4B', 4096, 'admit', undefined],
    ['4B', 8192, 'admit', undefined],
    ['8B', 4096, 'downgrade', [{field: 'noExtraBufts', from: false, to: true}]],
    ['8B', 8192, 'downgrade', [{field: 'noExtraBufts', from: false, to: true}]],
  ] as const)(
    '%s at %i ctx on 8 GB with mmap and repack both on: %s',
    (model, nCtx, kind, changes) => {
      const verdict = planLoad(input(model, nCtx, 8, 'cpu+mmap'));

      expect(verdict.kind).toBe(kind);
      expect(verdict.kind === 'downgrade' && verdict.changes).toEqual(
        changes ?? false,
      );
      expect(verdict.peakBytes).toBeLessThanOrEqual(8 * GB);
    },
  );

  it.each([
    // weights + f16 KV + CPU scratch (128 MiB) + reserve (600 MiB)
    ['8B', 4096, 4_920_734_016 + 4096 * 131_072 + 128 * MiB + 600 * MiB],
    ['4B', 8192, 2_497_280_960 + 8192 * 147_456 + 128 * MiB + 600 * MiB],
  ] as const)(
    'admits %s at %i ctx with its exact peak',
    (model, nCtx, peak) => {
      expect(planLoad(input(model, nCtx, 8, 'cpu'))).toEqual({
        kind: 'admit',
        peakBytes: peak,
      });
    },
  );

  it('counts mmap + repack as a second copy of the weights', () => {
    const both = planPeakTerms(input('8B', 4096, 8, 'cpu+mmap'));
    const mmapOnly = planPeakTerms(
      input('8B', 4096, 8, 'cpu+mmap', {repack: false}),
    );

    expect(both.mmapRepack).toBe(models['8B'].weightsBytes);
    expect(mmapOnly.mmapRepack).toBe(0);
  });

  it('grows the KV cache with the context and shrinks it with q8_0', () => {
    const kv = (nCtx: number, kvType: string) =>
      planPeakTerms(input('8B', nCtx, 8, 'cpu', {kvType})).kvCache;

    // 32 layers x 8 KV heads x 128 dims x (K + V) x 2 bytes per token.
    expect(kv(4096, 'f16')).toBe(4096 * 32 * 8 * 128 * 2 * 2);
    expect(kv(8192, 'f16')).toBe(2 * kv(4096, 'f16'));
    expect(kv(4096, 'q8_0')).toBeLessThan(kv(4096, 'f16') * 0.6);
  });

  it('adds the projector, draft, embedding and speech models', () => {
    const base = planPeakTerms(input('1B', 4096, 8, 'cpu'));
    const all = planPeakTerms(
      input('1B', 4096, 8, 'cpu', {
        mmprojBytes: 400 * MiB,
        draftBytes: 100 * MiB,
        embeddingBytes: 300 * MiB,
        sttBytes: 200 * MiB,
        ttsBytes: 350 * MiB,
      }),
    );

    expect(sum(all) - sum(base)).toBe(1350 * MiB);
  });

  it('reserves the low-memory threshold, never under 600 MB', () => {
    const reserve = (lowMemThresholdBytes?: number) =>
      planPeakTerms(input('1B', 4096, 8, 'cpu', {lowMemThresholdBytes}))
        .reserve;

    expect(reserve(undefined)).toBe(PLAN_RESERVE_FLOOR_BYTES);
    expect(reserve(200 * MiB)).toBe(600 * MiB);
    expect(reserve(900 * MiB)).toBe(900 * MiB);
  });

  it('counts each backend its own scratch', () => {
    expect(planPeakTerms(input('1B', 4096, 8, 'cpu')).scratch).toBe(
      BACKEND_SCRATCH_BYTES.cpu,
    );
    expect(planPeakTerms(input('1B', 4096, 8, 'gpu')).scratch).toBe(
      BACKEND_SCRATCH_BYTES.cpu + BACKEND_SCRATCH_BYTES.gpu,
    );
  });

  describe('downgrade order', () => {
    it('halves the context first and stops when it fits', () => {
      expect(planLoad(input('4B', 8192, 4, 'cpu'))).toMatchObject({
        kind: 'downgrade',
        changes: [{field: 'ctx', from: 8192, to: 4096}],
      });
    });

    it('takes the context to 2048, then a q8_0 KV cache on the CPU', () => {
      expect(planLoad(input('4B', 8192, 6, 'cpu+mmap'))).toMatchObject({
        kind: 'downgrade',
        changes: [
          {field: 'ctx', from: 8192, to: PLAN_MIN_CTX},
          {field: 'kvType', from: 'f16', to: 'q8_0'},
        ],
      });
    });

    it('cuts GPU layers after the context, never touching the KV type', () => {
      expect(planLoad(input('4B', 8192, 4, 'gpu'))).toEqual({
        kind: 'downgrade',
        peakBytes: expect.any(Number),
        changes: [
          {field: 'ctx', from: 8192, to: PLAN_MIN_CTX},
          {field: 'nGpuLayers', from: 99, to: 4},
        ],
      });
    });

    it('drops repack while keeping mmap and gives back cuts it no longer needs', () => {
      expect(planLoad(input('4B', 8192, 4, 'cpu+mmap'))).toMatchObject({
        kind: 'downgrade',
        changes: [
          {field: 'ctx', from: 8192, to: 4096},
          {field: 'noExtraBufts', from: false, to: true},
        ],
      });
    });

    it('never raises a context already under the floor', () => {
      const verdict = planLoad(input('8B', 1024, 6, 'cpu+mmap'));

      expect(verdict.kind).toBe('downgrade');
      expect(
        verdict.kind === 'downgrade' &&
          verdict.changes.some(change => change.field === 'ctx'),
      ).toBe(false);
    });

    it('breaks the GPU + mmap + repack deadlock by dropping repack while reducing GPU layers', () => {
      const gpuMmapRepack = input('4B', 8192, 4, 'gpu', {
        useMmap: true,
        repack: true,
      });
      const verdict = planLoad(gpuMmapRepack);

      expect(verdict.kind).toBe('downgrade');
      expect(verdict.peakBytes).toBeLessThanOrEqual(4 * GB);
      if (verdict.kind === 'downgrade') {
        expect(verdict.changes).toContainEqual({
          field: 'noExtraBufts',
          from: false,
          to: true,
        });
      }
    });

    it('downgrades to q8_0 KV cache once GPU offload falls back to 0 layers (CPU)', () => {
      const cpuF16Peak = sum(
        planPeakTerms(
          input('4B', PLAN_MIN_CTX, 8, 'gpu', {
            useMmap: false,
            repack: false,
            nGpuLayers: 0,
            kvType: 'f16',
          }),
        ),
      );
      const cpuQ8Peak = sum(
        planPeakTerms(
          input('4B', PLAN_MIN_CTX, 8, 'gpu', {
            useMmap: false,
            repack: false,
            nGpuLayers: 0,
            kvType: 'q8_0',
          }),
        ),
      );
      const tightBudget = Math.floor((cpuF16Peak + cpuQ8Peak) / 2);
      const verdict = planLoad(
        input('4B', 8192, 8, 'gpu', {
          useMmap: false,
          repack: false,
          nGpuLayers: 99,
          kvType: 'f16',
          budgetBytes: tightBudget,
        }),
      );

      expect(verdict.kind).toBe('downgrade');
      expect(verdict.peakBytes).toBeLessThanOrEqual(tightBudget);
      if (verdict.kind === 'downgrade') {
        expect(verdict.changes).toContainEqual({
          field: 'nGpuLayers',
          from: 99,
          to: 0,
        });
        expect(verdict.changes).toContainEqual({
          field: 'kvType',
          from: 'f16',
          to: 'q8_0',
        });
      }
    });
  });

  it('rejects with a plain reason when nothing fits', () => {
    const verdict = planLoad(input('8B', 8192, 4, 'cpu+mmap'));

    expect(verdict).toMatchObject({kind: 'reject', budgetBytes: 4 * GB});
    expect(verdict.peakBytes).toBeGreaterThan(4 * GB);
    expect(verdict.kind === 'reject' && verdict.reason).toMatch(
      /4\.0 GB is available/,
    );
  });

  it('without a header counts no KV cache and skips the context steps', () => {
    const verdict = planLoad(
      input('8B', 8192, 6, 'cpu+mmap', {metadata: undefined}),
    );

    expect(verdict).toMatchObject({
      kind: 'downgrade',
      changes: [{field: 'noExtraBufts', from: false, to: true}],
    });
  });

  it('rejects weights larger than the budget whatever the settings', () => {
    expect(
      planLoad(input('8B', 2048, 4, 'cpu', {metadata: undefined})).kind,
    ).toBe('reject');
  });

  describe('live available memory safety', () => {
    it('switches non-mmap repack Android loads to clean mmap + noExtraBufts when anon exceeds live available memory', () => {
      // Mirrors a 4.48 GB Medium model on a 12 GB phone with 4.0 GB live available RAM.
      const verdict = planLoad({
        ...input('8B', 4096, 11.65, 'cpu'),
        weightsBytes: 4.48 * GB,
        useMmap: false,
        repack: true,
        availableBytes: 4.0 * GB,
        workingSetReserveBytes: Math.round(11.65 * GB * 0.28),
      });

      expect(verdict.kind).toBe('downgrade');
      if (verdict.kind === 'downgrade') {
        expect(verdict.changes).toContainEqual({
          field: 'useMmap',
          from: false,
          to: true,
        });
        expect(verdict.changes).toContainEqual({
          field: 'noExtraBufts',
          from: false,
          to: true,
        });
      }
    });

    it('disables useMlock when locked weights would exceed live available memory', () => {
      const verdict = planLoad({
        ...input('8B', 4096, 11.65, 'cpu'),
        useMmap: true,
        useMlock: true,
        repack: false,
        availableBytes: 4.5 * GB,
      });

      expect(verdict.kind).toBe('downgrade');
      if (verdict.kind === 'downgrade') {
        expect(verdict.changes).toContainEqual({
          field: 'useMlock',
          from: true,
          to: false,
        });
      }
    });

    it('cuts GPU layers to fit live available memory', () => {
      const verdict = planLoad({
        ...input('8B', 4096, 11.65, 'gpu'),
        useMmap: true,
        repack: false,
        nGpuLayers: 99,
        availableBytes: 4.5 * GB,
      });

      expect(verdict.kind).toBe('downgrade');
      if (verdict.kind === 'downgrade') {
        const gpuChange = verdict.changes.find(c => c.field === 'nGpuLayers');
        expect(gpuChange).toBeDefined();
        expect(
          gpuChange && typeof gpuChange.to === 'number' && gpuChange.to,
        ).toBeLessThan(32);
      }
    });

    it('falls back to nGpuLayers=0 when metadata is missing and GPU buffers exceed live available memory', () => {
      const verdict = planLoad({
        ...input('8B', 4096, 11.65, 'gpu'),
        metadata: undefined,
        useMmap: true,
        repack: false,
        nGpuLayers: 99,
        availableBytes: 4.5 * GB,
      });

      expect(verdict.kind).toBe('downgrade');
      if (verdict.kind === 'downgrade') {
        expect(verdict.changes).toContainEqual({
          field: 'nGpuLayers',
          from: 99,
          to: 0,
        });
      }
    });

    it('refuses immediately with 1 clear sentence when OS reports lowMemory', () => {
      const verdict = planLoad({
        ...input('1B', 4096, 8, 'cpu'),
        useMmap: true,
        repack: false,
        availableBytes: 400 * MiB,
        lowMemory: true,
      });

      expect(verdict.kind).toBe('reject');
      if (verdict.kind === 'reject') {
        expect(verdict.reason).toMatch(/close other apps|smaller model/i);
      }
    });

    it('refuses with 1 clear sentence when even clean mmap buffers exceed live available memory', () => {
      const verdict = planLoad({
        ...input('8B', 4096, 11.65, 'cpu'),
        useMmap: true,
        repack: false,
        availableBytes: 500 * MiB,
      });

      expect(verdict.kind).toBe('reject');
      if (verdict.kind === 'reject') {
        expect(verdict.reason).toMatch(/close other apps|smaller model/i);
      }
    });

    // A 12 GB class phone reports 11.65 GB in total and about 3.4 GB available
    // with other apps open. Memory-mapped weights still have to stay resident.
    const phone = (weightsBytes: number, availableBytes: number) =>
      planLoad({
        ...input('8B', 4096, 11.65, 'cpu'),
        weightsBytes,
        useMmap: true,
        repack: false,
        availableBytes,
        lowMemThresholdBytes: 0.9 * GB,
        workingSetReserveBytes: Math.round(11.65 * GB * 0.28),
      });

    it('refuses a 7.36 GB memory-mapped model when 3.4 GB is available on a 12 GB phone', () => {
      const verdict = phone(7_359_259_808, 3.4 * GB);

      expect(verdict.kind).toBe('reject');
      if (verdict.kind === 'reject') {
        expect(verdict.budgetBytes).toBe(3.4 * GB);
        expect(verdict.peakBytes).toBeGreaterThan(
          7_359_259_808 - 11.65 * GB * BACKGROUND_EVICTABLE_SHARE,
        );
        expect(verdict.reason).toMatch(
          /^Needs about \d+\.\d GB of memory at context 2048, but only 3\.4 GB is available — close other apps or choose a smaller model\.$/,
        );
      }
    });

    it('still loads a 4.48 GB memory-mapped model when 3.4 GB is available on a 12 GB phone', () => {
      expect(phone(4_482_402_656, 3.4 * GB).kind).not.toBe('reject');
    });

    it('still loads a 1.13 GB memory-mapped model when 1.5 GB is available', () => {
      expect(phone(1_132_208_000, 1.5 * GB).kind).not.toBe('reject');
    });
  });
});

describe('applyMemoryChanges', () => {
  const params = {
    n_ctx: 8192,
    n_batch: 4096,
    n_ubatch: 512,
    cache_type_k: 'f16',
    cache_type_v: 'f16',
    flash_attn_type: 'off',
    n_gpu_layers: 99,
    use_mmap: true,
    use_mlock: true,
    no_extra_bufts: false,
  };

  it('applies every change and re-clamps the batch to the context', () => {
    expect(
      applyMemoryChanges(params, [
        {field: 'ctx', from: 8192, to: 2048},
        {field: 'kvType', from: 'f16', to: 'q8_0'},
        {field: 'nGpuLayers', from: 99, to: 8},
        {field: 'useMmap', from: true, to: false},
        {field: 'useMlock', from: true, to: false},
        {field: 'noExtraBufts', from: false, to: true},
      ]),
    ).toEqual({
      ...params,
      n_ctx: 2048,
      n_batch: 2048,
      n_ubatch: 512,
      cache_type_k: 'q8_0',
      n_gpu_layers: 8,
      use_mmap: false,
      use_mlock: false,
      no_extra_bufts: true,
    });
  });

  it('quantizes the V cache only with flash attention on', () => {
    const change = [{field: 'kvType', from: 'f16', to: 'q8_0'}] as const;

    expect(applyMemoryChanges(params, [...change]).cache_type_v).toBe('f16');
    expect(
      applyMemoryChanges({...params, flash_attn_type: 'on'}, [...change])
        .cache_type_v,
    ).toBe('q8_0');
  });

  it('leaves the params alone with no changes', () => {
    expect(applyMemoryChanges(params, [])).toEqual(params);
  });
});

describe('memoryBackendFor', () => {
  it.each([
    [['CPU'], 99, 'android', 'cpu'],
    [undefined, 0, 'android', 'cpu'],
    [undefined, 99, 'android', 'cpu'],
    [undefined, 99, 'ios', 'gpu'],
    [['Adreno (TM) 750'], 99, 'android', 'gpu'],
    [['Adreno (TM) 750'], 0, 'android', 'cpu'],
    [['HTP0'], 99, 'android', 'npu'],
  ] as const)('%j with %i layers on %s is %s', (devices, layers, os, want) => {
    expect(
      memoryBackendFor(devices ? [...devices] : undefined, layers, os),
    ).toBe(want);
  });
});

describe('cleanMappedWeightBytes', () => {
  const base = {
    weightsBytes: models['8B'].weightsBytes,
    metadata: models['8B'].metadata,
    nGpuLayers: 0,
    backend: 'cpu' as const,
    useMmap: true,
    useMlock: false,
    repack: false,
  };

  it('counts every CPU weight of a clean memory-mapped load', () => {
    expect(cleanMappedWeightBytes(base)).toBe(base.weightsBytes);
  });

  it.each([
    ['not mapped', {useMmap: false}],
    ['repacked into anonymous memory', {repack: true}],
    ['locked', {useMlock: true}],
  ])('counts nothing when the weights are %s', (_name, change) => {
    expect(cleanMappedWeightBytes({...base, ...change})).toBe(0);
  });

  it('leaves out the layers offloaded to an accelerator', () => {
    expect(
      cleanMappedWeightBytes({...base, nGpuLayers: 16, backend: 'gpu'}),
    ).toBe(base.weightsBytes / 2);
  });
});
