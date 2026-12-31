import {diagnoseModelLoadError} from '../modelLoadErrors';
import {
  buildModelLoadReport,
  formatModelLoadReportText,
} from '../modelLoadReport';

const GB = 1e9;
const MB = 1e6;

describe('diagnoseModelLoadError (plain sentence + next step)', () => {
  it('explains dflash draft helper clearly as not a chat model', () => {
    const d = diagnoseModelLoadError({
      error: new Error('Failed to load model'),
      model: {
        name: 'dflash-Qwen4-35B-A3B-Q4_K_M',
        filename: 'MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf',
        size: 240.36 * MB,
        ggufMetadata: {
          architecture: 'dflash',
          general_type: 'model',
          n_layers: 5,
          n_embd: 2048,
          n_head: 16,
          n_head_kv: 2,
          n_vocab: 248320,
          n_embd_head_k: 128,
          n_embd_head_v: 128,
        },
      },
    });
    expect(d.category).toBe('not_chat_model');
    expect(d.who).toBe('loader');
    expect(d.plainMessage).toMatch(/draft helper, not a chat model/i);
    expect(d.rawError).toBe('Failed to load model');
  });

  it('explains mmproj image projector clearly as not a chat model', () => {
    const d = diagnoseModelLoadError({
      error: new Error('Failed to load model'),
      model: {
        name: 'mmproj-BF16',
        filename: 'mmproj-BF16.gguf',
        size: 902.82 * MB,
        ggufRole: 'projector',
      },
    });
    expect(d.category).toBe('not_chat_model');
    expect(d.plainMessage).toMatch(/image projector, not a chat model/i);
  });

  it('explains too-big model clearly with next step', () => {
    const d = diagnoseModelLoadError({
      error: new Error('Model loading refused'),
      memoryRejectedReason:
        'Needs about 35.8 GB at its smallest settings, but only 11.7 GB is available.',
      model: {
        name: 'Qwen4-35B-A3B-UD-Q4_K_M',
        filename: 'Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
        size: 35.18 * GB,
      },
      deviceMemoryBytes: 11.65 * GB,
    });
    expect(d.category).toBe('too_big');
    expect(d.plainMessage).toMatch(/too big for this phone/i);
    expect(d.provenCause).toContain('35.8 GB');
  });

  it.each([0, -1, Number.NaN])(
    'reports the engine failure without comparing against unavailable memory %p',
    deviceMemoryBytes => {
      const d = diagnoseModelLoadError({
        error: new Error('Out of memory'),
        model: {name: 'Test', filename: 'Test.gguf', size: 2 * GB},
        deviceMemoryBytes,
      });
      expect(d.category).toBe('too_big');
      expect(d.provenCause).toMatch(/engine ran out of memory/i);
    },
  );

  it('distinguishes matching the entire memory from exceeding it', () => {
    const input = {
      error: new Error('Failed to load model'),
      model: {name: 'Test', filename: 'Test.gguf', size: 8 * GB},
    };
    const exact = diagnoseModelLoadError({...input, deviceMemoryBytes: 8 * GB});
    const over = diagnoseModelLoadError({...input, deviceMemoryBytes: 4 * GB});
    expect(exact.category).toBe('too_big');
    expect(exact.provenCause).toContain('equals phone memory');
    expect(over.provenCause).toContain('exceeds phone memory');
  });

  it('explains broken or incomplete download clearly', () => {
    const d = diagnoseModelLoadError({
      error: new Error('not a GGUF file (bad magic)'),
      model: {
        name: 'Qwen3.5-4B',
        filename: 'Qwen3.5-4B-Q4_0.gguf',
        size: 2.58 * GB,
      },
      fileExists: true,
    });
    expect(d.category).toBe('broken_download');
    expect(d.who).toBe('download');
    expect(d.plainMessage).toMatch(/broken or incomplete/i);
  });

  it('explains unsupported model format clearly', () => {
    const d = diagnoseModelLoadError({
      error: new Error(
        'error loading model: unknown model architecture: qwen99',
      ),
      model: {
        name: 'Qwen99-4B',
        filename: 'Qwen99-4B-Q4_0.gguf',
        size: 2.5 * GB,
      },
    });
    expect(d.category).toBe('unsupported_format');
    expect(d.who).toBe('engine');
    expect(d.plainMessage).toMatch(/not supported by this version of Mimir/i);
  });

  it('uses "not known yet" when engine gives only a generic failure with no proven cause', () => {
    const d = diagnoseModelLoadError({
      error: new Error('Failed to load model'),
      model: {
        name: 'Qwen3.5-4B',
        filename: 'Qwen3.5-4B-Q4_0.gguf',
        size: 2.58 * GB,
      },
      fileExists: true,
      deviceMemoryBytes: 11.65 * GB,
    });
    expect(d.category).toBe('unknown');
    expect(d.provenCause).toBe('not known yet');
    expect(d.who).toBe('engine');
    expect(d.rawError).toBe('Failed to load model');
  });
});

describe('buildModelLoadReport (6 answers filled from app facts, offline)', () => {
  it('keeps model names and multiline engine errors inside their table cells', () => {
    const raw = 'unsupported format | part 1\r\ncheck header';
    const diagnosis = diagnoseModelLoadError({error: new Error(raw)});
    const report = buildModelLoadReport({
      screen: 'Models',
      modelName: 'Demo | Q4\nLocal',
      filename: 'model|q4.gguf',
      diagnosis,
    });
    const text = formatModelLoadReportText(report);
    const table = text.split('\n\n')[1].split('\n');
    expect(table).toHaveLength(8);
    expect(table[2]).toBe(
      '| What | Model failed to load (Demo \\| Q4 Local) |',
    );
    expect(table[4]).toBe(
      '| Why | unsupported format \\| part 1 check header |',
    );
    expect(table[5]).toContain('model\\|q4.gguf');
    expect(text).toContain(`Engine error: ${raw}`);
    expect(report.why).toBe(raw);
  });

  it('fills What, How, Why, Where, When, Who and formats copyable Markdown without absolute paths or old app name', () => {
    const diagnosis = diagnoseModelLoadError({
      error: new Error('Failed to load model'),
      model: {
        name: 'dflash-Qwen4-35B-A3B-Q4_K_M',
        filename:
          '/storage/emulated/0/Download/Mimir/models/dflash-Qwen4-35B-A3B-Q4_K_M.gguf',
        size: 240.36 * MB,
      },
    });
    const report = buildModelLoadReport({
      screen: 'Models',
      modelName: 'dflash-Qwen4-35B-A3B-Q4_K_M',
      filename:
        '/storage/emulated/0/Download/Mimir/models/dflash-Qwen4-35B-A3B-Q4_K_M.gguf',
      modelSizeBytes: 240.36 * MB,
      phoneModel: 'Galaxy S25 Ultra',
      osName: 'Android',
      osVersion: '17',
      totalMemoryBytes: 11.65 * GB,
      appVersion: '0.1.0-mvp.3',
      occurredAt: new Date(2026, 11, 14, 20, 43),
      diagnosis,
      contextParams: {
        n_ctx: 2048,
        n_batch: 512,
        n_threads: 6,
        n_gpu_layers: 0,
        devices: ['CPU'],
        use_mmap: false,
      },
    });

    expect(report.what).toContain('dflash-Qwen4-35B-A3B-Q4_K_M');
    expect(report.how).toBe('Pre-load GGUF model check');
    expect(report.why).toMatch(/draft/i);
    expect(report.where).toContain('Models screen');
    expect(report.where).toContain('dflash-Qwen4-35B-A3B-Q4_K_M.gguf');
    expect(report.where).not.toContain('/storage/emulated/0');
    expect(report.where).toContain('Galaxy S25 Ultra');
    expect(report.where).toContain('Android 17');
    expect(report.when).toContain('2026-12-14 20:43');
    expect(report.when).toContain('Mimir 0.1.0-mvp.3');
    expect(report.who).toBe('loader');

    const text = formatModelLoadReportText(report);
    expect(text).toContain('| What |');
    expect(text).toContain('| How |');
    expect(text).toContain('| Why |');
    expect(text).toContain('| Where |');
    expect(text).toContain('| When |');
    expect(text).toContain('| Who | loader |');
    expect(text).toContain('Engine error: Failed to load model');
    expect(text).not.toMatch(/pocketpal/i);
  });
});
