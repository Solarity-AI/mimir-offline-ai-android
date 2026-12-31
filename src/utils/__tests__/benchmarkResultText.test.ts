import {mockResult} from '../../../jest/fixtures/benchmark';
import {l10n} from '../../locales';
import {formatBenchmarkResultText} from '../benchmarkResultText';
import {CacheType} from '../types';

const phone = {
  brand: 'samsung',
  model: 'SM-S938B',
  systemName: 'Android',
  systemVersion: '16',
};

describe('formatBenchmarkResultText', () => {
  it('names the chipset of the phone and the devices the model ran on', () => {
    const lines = formatBenchmarkResultText(
      {
        ...mockResult,
        initSettings: {
          version: '2.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 512,
          n_threads: 6,
          n_gpu_layers: 99,
          devices: ['GPUOpenCL', 'CPU'],
          flash_attn_type: 'off',
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true',
          use_mlock: false,
        },
      },
      {...phone, chipset: 'SM8750'},
      l10n.en,
    ).split('\n');

    expect(lines).toContain('samsung SM-S938B • Android 16');
    expect(lines).toContain('Chipset: SM8750');
    expect(lines).toContain(
      'CPU Threads: 6 • GPU Layers: 99 • Device: GPUOpenCL, CPU',
    );
  });

  it('has no chipset line when the phone does not name it', () => {
    const text = formatBenchmarkResultText(
      mockResult,
      {...phone, chipset: null},
      l10n.en,
    );

    expect(text).toContain('samsung SM-S938B • Android 16');
    expect(text).not.toContain('Chipset');
  });
});
