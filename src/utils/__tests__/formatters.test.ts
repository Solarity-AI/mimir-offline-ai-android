import {
  formatBytes,
  formatNumber,
  getDisplayNameFromFilename,
  getOriginalModelName,
  timeAgo,
} from '../formatters';
import {l10n} from '../../locales';
import {ModelOrigin} from '../types';

describe('formatBytes', () => {
  it('should format bytes correctly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.02 kB');
    expect(formatBytes(1048576)).toBe('1.05 MB');
  });

  it.each([
    [9_990_000, '9.99 MB'],
    [9_999_000, '10.0 MB'],
    [99_940_000, '99.9 MB'],
    [99_990_000, '100 MB'],
    [999_490_000, '999 MB'],
    [999_500_000, '1.00 GB'],
    [999_999_999, '1.00 GB'],
    [1_000_000_000, '1.00 GB'],
  ] as const)(
    'rounds the model size label for %s bytes to %s',
    (bytes, label) => {
      expect(formatBytes(bytes, 2, false, true)).toBe(label);
    },
  );

  it('uses 1024 as the carry boundary for binary labels', () => {
    expect(formatBytes(1000 * 1024, 2, true, true)).toBe('1000 KiB');
    expect(formatBytes(1024 * 1024 - 1, 2, true, true)).toBe('1.00 MiB');
  });

  it('returns 0 B for negative and non-finite inputs', () => {
    expect(formatBytes(-512)).toBe('0 B');
    expect(formatBytes(NaN)).toBe('0 B');
    expect(formatBytes(Infinity)).toBe('0 B');
    expect(formatBytes(-Infinity)).toBe('0 B');
  });

  it('clamps sub-byte positive sizes to B instead of undefined units', () => {
    expect(formatBytes(0.5)).toBe('0.5 B');
    expect(formatBytes(0.5, 2, true)).toBe('0.5 B');
    expect(formatBytes(0.5, 2, false, true)).toBe('0.50 B');
    expect(formatBytes(0.001)).toBe('0 B');
  });

  it('clamps huge byte counts to the largest unit instead of undefined', () => {
    expect(formatBytes(1e27)).toBe('1000 YB');
    expect(formatBytes(Math.pow(1024, 9), 2, true)).toBe('1024 YiB');
    expect(formatBytes(1e27, 2, false, true)).toBe('1000 YB');
  });
});

describe('formatNumber', () => {
  it('should format numbers correctly', () => {
    expect(formatNumber(500)).toBe('500');
    expect(formatNumber(1500)).toBe('1.5k');
    expect(formatNumber(1500000)).toBe('1.5m');
  });

  it('guards non-finite numbers instead of appending unit suffixes', () => {
    expect(formatNumber(NaN)).toBe('0');
    expect(formatNumber(Infinity)).toBe('0');
    expect(formatNumber(-Infinity)).toBe('0');
  });

  it('preserves trailing integer zeros when fractionDigits is 0', () => {
    expect(formatNumber(10_000, 0)).toBe('10k');
    expect(formatNumber(100_000, 0, true)).toBe('100K');
    expect(formatNumber(20_000_000, 0, true)).toBe('20M');
    expect(formatNumber(30_000_000_000, 0, true)).toBe('30B');
  });
});

describe('getDisplayNameFromFilename', () => {
  it('should strip .gguf extension', () => {
    expect(getDisplayNameFromFilename('model-q4_0.gguf')).toBe('model-q4_0');
  });

  it('should strip .GGUF extension (case-insensitive)', () => {
    expect(getDisplayNameFromFilename('model-q4_0.GGUF')).toBe('model-q4_0');
  });

  it('should return empty string for empty input', () => {
    expect(getDisplayNameFromFilename('')).toBe('');
  });

  it('should return filename unchanged if no .gguf extension', () => {
    expect(getDisplayNameFromFilename('model-q4_0')).toBe('model-q4_0');
  });
});

describe('getOriginalModelName', () => {
  it('should return the filename-derived name for preset models', () => {
    const presetModel = {
      id: 'some/preset/gemma-2-2b-it-Q6_K.gguf',
      filename: 'gemma-2-2b-it-Q6_K.gguf',
      origin: ModelOrigin.PRESET,
    };

    expect(getOriginalModelName(presetModel)).toBe('gemma-2-2b-it-Q6_K');
  });

  it('should strip .gguf for local models', () => {
    const localModel = {
      id: 'local-id',
      filename: 'my-model.gguf',
      origin: ModelOrigin.LOCAL,
    };

    expect(getOriginalModelName(localModel)).toBe('my-model');
  });

  it('should derive the name from the filename for any preset', () => {
    const orphanPreset = {
      id: 'unknown-preset-id',
      filename: 'orphan.gguf',
      origin: ModelOrigin.PRESET,
    };

    expect(getOriginalModelName(orphanPreset)).toBe('orphan');
  });

  it('should strip .gguf for HF models', () => {
    const hfModel = {
      id: 'hf-id',
      filename: 'hf-model.gguf',
      origin: ModelOrigin.HF,
    };

    expect(getOriginalModelName(hfModel)).toBe('hf-model');
  });
});

describe('timeAgo', () => {
  it('does not call a missing or unparseable date just now', () => {
    expect(timeAgo('', l10n.en, 'short')).toBe('date unknown');
    expect(timeAgo('not-a-date', l10n.en, 'long')).toBe('Update date unknown');
  });

  it('still calls a current date just now', () => {
    expect(timeAgo(new Date(), l10n.en, 'short')).toBe('just now');
  });
});
