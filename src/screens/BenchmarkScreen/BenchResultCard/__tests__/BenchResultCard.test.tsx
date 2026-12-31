import React from 'react';
import {Alert} from 'react-native';
import Share from 'react-native-share';
import {fireEvent, render, waitFor} from '../../../../../jest/test-utils';
import {BenchResultCard} from '../BenchResultCard';
import {BenchmarkResult, CacheType} from '../../../../utils/types';
import {l10n} from '../../../../locales';

jest.mock('react-native-share', () => ({
  __esModule: true,
  default: {open: jest.fn()},
}));

describe('BenchResultCard', () => {
  const mockResult: BenchmarkResult = {
    config: {
      pp: 1,
      tg: 1,
      pl: 512,
      nr: 3,
      label: 'Default',
    },
    modelDesc: 'Test Model',
    modelSize: 1000 * 1000 * 500, // 500 MB
    modelNParams: 7000000000, // 7B
    ppAvg: 20.5,
    ppStd: 1.2,
    tgAvg: 30.5,
    tgStd: 2.1,
    timestamp: new Date().toISOString(),
    modelId: 'test-model-id',
    modelName: 'Test Model',
    filename: 'test-model.gguf',
    uuid: 'test-uuid',
    oid: 'model-oid',
    initSettings: {
      version: '2.0',
      n_ctx: 2048,
      n_batch: 512,
      n_ubatch: 128,
      n_threads: 4,
      n_gpu_layers: 20,
      flash_attn_type: 'auto',
      cache_type_k: CacheType.F16,
      cache_type_v: CacheType.F16,
      use_mmap: 'true' as const,
      use_mlock: false,
    },
    wallTimeMs: 5000, // 5 seconds
    peakMemoryUsage: {
      total: 8 * 1000 * 1000 * 1000, // 8 GB
      used: 4 * 1000 * 1000 * 1000, // 4 GB
      percentage: 50,
    },
  };

  const mockOnDelete = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders benchmark result data correctly', () => {
    const {getByText} = render(
      <BenchResultCard result={mockResult} onDelete={mockOnDelete} />,
    );

    // Model info
    expect(getByText('Test Model')).toBeTruthy();
    expect(getByText(/500 MB/)).toBeTruthy();
    expect(getByText(/7B params/)).toBeTruthy();

    // Benchmark results
    expect(getByText('20.50 t/s')).toBeTruthy();
    expect(getByText('30.50 t/s')).toBeTruthy();

    // Configuration
    expect(getByText(/PP: 1 • TG: 1 • PL: 512 • Rep: 3/)).toBeTruthy();

    // Memory & time
    expect(getByText('5s')).toBeTruthy();
    expect(getByText('50.0%')).toBeTruthy();
    expect(getByText(/4 GB \/ 8 GB/)).toBeTruthy();
  });

  it('formats different durations correctly', () => {
    // Test with milliseconds
    const shortResult = {...mockResult, wallTimeMs: 500};
    const {getByText, rerender} = render(
      <BenchResultCard result={shortResult} onDelete={mockOnDelete} />,
    );
    expect(getByText('500ms')).toBeTruthy();

    // Test with seconds
    const secondsResult = {...mockResult, wallTimeMs: 3500};
    rerender(
      <BenchResultCard result={secondsResult} onDelete={mockOnDelete} />,
    );
    expect(getByText('3s')).toBeTruthy();

    // Test with minutes and seconds
    const minutesResult = {...mockResult, wallTimeMs: 125000}; // 2m 5s
    rerender(
      <BenchResultCard result={minutesResult} onDelete={mockOnDelete} />,
    );
    expect(getByText('2m 5s')).toBeTruthy();
  });

  it('handles delete button press', () => {
    const {getByTestId} = render(
      <BenchResultCard result={mockResult} onDelete={mockOnDelete} />,
    );

    const deleteButton = getByTestId('delete-result-button');
    fireEvent.press(deleteButton);

    expect(mockOnDelete).toHaveBeenCalledWith(mockResult.timestamp);
  });

  it('offers no benchmark upload', () => {
    const {queryByTestId, queryByText} = render(
      <BenchResultCard result={mockResult} onDelete={mockOnDelete} />,
    );

    expect(queryByTestId('submit-benchmark-button')).toBeNull();
    expect(queryByText(/Leaderboard/)).toBeNull();
  });

  describe('sharing', () => {
    const open = jest.mocked(Share.open);

    const share = async (result: BenchmarkResult) => {
      const view = render(
        <BenchResultCard result={result} onDelete={mockOnDelete} />,
      );
      fireEvent.press(view.getByTestId('share-result-button'));
      await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
      return open.mock.calls[0][0].message;
    };

    beforeEach(() => {
      open.mockReset();
      open.mockResolvedValue({success: true, message: ''});
    });

    it('shares the result, the settings and the phone as plain text', async () => {
      const text = await share({
        ...mockResult,
        timestamp: '2026-01-02T03:04:05.000Z',
      });

      expect(text).toBe(
        [
          'Mimir • Benchmark',
          'Test Model',
          'test-model.gguf',
          '500 MB • 7B params',
          '',
          'Prompt Processing: 20.50 t/s',
          'Token Generation: 30.50 t/s',
          'Total Time: 5s',
          'Peak Memory: 50.0% (4 GB / 8 GB)',
          '',
          'Benchmark Config: PP: 1 • TG: 1 • PL: 512 • Rep: 3',
          'Model Settings:',
          'Context: 2048 • Batch: 512 • UBatch: 128',
          'CPU Threads: 4 • GPU Layers: 20',
          'Flash Attention Enabled • Cache Types: f16/f16',
          '',
          'Apple iPhone 12 • iOS 14.5',
          '2026-01-02T03:04:05.000Z',
        ].join('\n'),
      );
      expect(mockOnDelete).not.toHaveBeenCalled();
    });

    it('leaves out what was not measured', async () => {
      const text = await share({
        ...mockResult,
        initSettings: undefined,
        peakMemoryUsage: undefined,
        wallTimeMs: undefined,
      });

      expect(text).toContain('Token Generation: 30.50 t/s');
      expect(text).not.toMatch(/Model Settings|Peak Memory|Total Time/);
      expect(text).not.toContain('undefined');
    });

    it('names the file without the folders of the phone', async () => {
      const text = await share({
        ...mockResult,
        filename: '/storage/emulated/0/Private/test-model.gguf',
      });

      expect(text).toContain('test-model.gguf');
      expect(text).not.toContain('Private');
    });

    it('says so when the share menu does not open', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      open.mockRejectedValue(new Error('no share target'));

      await share(mockResult);

      await waitFor(() =>
        expect(alert).toHaveBeenCalledWith(
          l10n.en.benchmark.buttons.share,
          l10n.en.benchmark.messages.shareFailed,
        ),
      );
      alert.mockRestore();
      log.mockRestore();
    });
  });

  it('renders without initSettings or peakMemoryUsage', () => {
    const minimalResult = {
      ...mockResult,
      initSettings: undefined,
      peakMemoryUsage: undefined,
      wallTimeMs: undefined,
    };

    const {queryByText} = render(
      <BenchResultCard result={minimalResult} onDelete={mockOnDelete} />,
    );

    // These should not be in the DOM
    expect(queryByText('Model Settings')).toBeNull();
    expect(queryByText('Peak Memory')).toBeNull();
    expect(queryByText('Total Time')).toBeNull();
  });

  describe('flash attention display', () => {
    it('displays flash attention enabled for flash_attn_type="auto"', () => {
      const resultWithAuto: BenchmarkResult = {
        ...mockResult,
        initSettings: {
          version: '2.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn_type: 'auto',
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true',
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={resultWithAuto} onDelete={mockOnDelete} />,
      );

      expect(getByText(/Flash Attention Enabled/)).toBeTruthy();
      expect(getByText(/Cache Types: f16\/f16/)).toBeTruthy();
    });

    it('displays flash attention enabled for flash_attn_type="on"', () => {
      const resultWithOn: BenchmarkResult = {
        ...mockResult,
        initSettings: {
          version: '2.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn_type: 'on',
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true',
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={resultWithOn} onDelete={mockOnDelete} />,
      );

      expect(getByText(/Flash Attention Enabled/)).toBeTruthy();
      expect(getByText(/Cache Types: f16\/f16/)).toBeTruthy();
    });

    it('displays flash attention disabled for flash_attn_type="off"', () => {
      const resultWithOff: BenchmarkResult = {
        ...mockResult,
        initSettings: {
          version: '2.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn_type: 'off',
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true',
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={resultWithOff} onDelete={mockOnDelete} />,
      );

      expect(getByText(/Flash Attention Disabled/)).toBeTruthy();
      expect(getByText(/Cache Types: f16\/f16/)).toBeTruthy();
    });

    it('handles legacy flash_attn boolean (true)', () => {
      const legacyResult = {
        ...mockResult,
        initSettings: {
          version: '1.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn: true, // Legacy boolean
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true' as const,
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={legacyResult} onDelete={mockOnDelete} />,
      );

      // Should display as enabled (legacy true -> auto)
      expect(getByText(/Flash Attention Enabled/)).toBeTruthy();
      expect(getByText(/Cache Types: f16\/f16/)).toBeTruthy();
    });

    it('handles legacy flash_attn boolean (false)', () => {
      const legacyResult = {
        ...mockResult,
        initSettings: {
          version: '1.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn: false, // Legacy boolean
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          use_mmap: 'true' as const,
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={legacyResult} onDelete={mockOnDelete} />,
      );

      // Should display as disabled (legacy false -> off)
      expect(getByText(/Flash Attention Disabled/)).toBeTruthy();
      expect(getByText(/Cache Types: f16\/f16/)).toBeTruthy();
    });

    it('displays cache types for all flash attention states', () => {
      // Cache types should be displayed regardless of flash attention state
      const resultWithOff: BenchmarkResult = {
        ...mockResult,
        initSettings: {
          version: '2.0',
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 128,
          n_threads: 4,
          n_gpu_layers: 20,
          flash_attn_type: 'off',
          cache_type_k: CacheType.Q8_0,
          cache_type_v: CacheType.Q4_0,
          use_mmap: 'true',
          use_mlock: false,
        },
      };

      const {getByText} = render(
        <BenchResultCard result={resultWithOff} onDelete={mockOnDelete} />,
      );

      expect(getByText(/Flash Attention Disabled/)).toBeTruthy();
      expect(getByText(/Cache Types: q8_0\/q4_0/)).toBeTruthy();
    });
  });
});
