import {Model, ModelOrigin} from '../../../utils/types';
import {buildSidecar, serializeSidecar} from '../sidecar';

const baseModel = (overrides: Partial<Model> = {}): Model =>
  ({
    id: 'org/repo/qwen3-4b-q4_k_m.gguf',
    author: 'org',
    repo: 'repo',
    name: 'Qwen3 4B',
    origin: ModelOrigin.HF,
    isLocal: false,
    size: 2_500_000_000,
    ...overrides,
  }) as Model;

describe('modelFolder sidecar', () => {
  const fixedNow = new Date('2026-12-14T12:00:00.000Z');
  const validHash =
    '0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef';

  it('builds a full sidecar for a Hugging Face model', () => {
    const sidecar = buildSidecar(
      baseModel(),
      'qwen3-4b-q4_k_m.gguf',
      2_500_000_000,
      `  ${validHash}  `,
      fixedNow,
    );

    expect(sidecar).toEqual({
      format: 'mimir-model-sidecar',
      version: 1,
      file: 'qwen3-4b-q4_k_m.gguf',
      sourceRepo: 'org/repo',
      origin: ModelOrigin.HF,
      quant: 'Q4_K_M',
      sizeBytes: 2_500_000_000,
      sha256: validHash.toLowerCase(),
      downloadedAt: '2026-12-14T12:00:00.000Z',
    });
  });

  it('infers sourceRepo from id when author/repo are missing', () => {
    const sidecar = buildSidecar(
      baseModel({author: '', repo: undefined}),
      'model.gguf',
      1024,
      undefined,
      fixedNow,
    );

    expect(sidecar.sourceRepo).toBe('org/repo');
    expect(sidecar.sha256).toBeUndefined();
    expect(sidecar.quant).toBeUndefined();
  });

  it('omits sourceRepo for local models and ignores invalid hashes', () => {
    const sidecar = buildSidecar(
      baseModel({
        id: 'local-1',
        origin: ModelOrigin.LOCAL,
        isLocal: true,
        author: 'someone',
        repo: 'something',
      }),
      'custom.gguf',
      512,
      'not-a-valid-sha256',
      fixedNow,
    );

    expect(sidecar.sourceRepo).toBeUndefined();
    expect(sidecar.sha256).toBeUndefined();
    expect(sidecar.origin).toBe(ModelOrigin.LOCAL);
  });

  it('serializes sidecar JSON with pretty formatting and trailing newline', () => {
    const sidecar = buildSidecar(
      baseModel(),
      'qwen3-4b-q4_k_m.gguf',
      123,
      validHash,
      fixedNow,
    );
    const json = serializeSidecar(sidecar);
    expect(json.endsWith('\n')).toBe(true);
    expect(JSON.parse(json)).toEqual(sidecar);
  });

  it('does not duplicate author when repo already includes author/repo', () => {
    const sidecar = buildSidecar(
      baseModel({author: 'org', repo: 'org/repo'}),
      'model.gguf',
      1024,
      undefined,
      fixedNow,
    );

    expect(sidecar.sourceRepo).toBe('org/repo');
  });

  it('uses a qualified author/repo from repo even when author is empty', () => {
    const sidecar = buildSidecar(
      baseModel({id: 'custom-id', author: '', repo: 'org/repo'}),
      'model.gguf',
      1024,
      undefined,
      fixedNow,
    );

    expect(sidecar.sourceRepo).toBe('org/repo');
  });

  it('omits sourceRepo when inferred id segments are empty', () => {
    const leadingSlash = buildSidecar(
      baseModel({id: '/repo/model.gguf', author: '', repo: undefined}),
      'model.gguf',
      1024,
      undefined,
      fixedNow,
    );
    const emptyRepo = buildSidecar(
      baseModel({id: 'org//model.gguf', author: '', repo: undefined}),
      'model.gguf',
      1024,
      undefined,
      fixedNow,
    );

    expect(leadingSlash.sourceRepo).toBeUndefined();
    expect(emptyRepo.sourceRepo).toBeUndefined();
  });
});
