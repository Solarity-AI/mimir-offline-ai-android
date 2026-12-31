/**
 * Property tests: a GGUF header that is cut off, or that arrives in pieces of
 * any size, is read completely or rejected, never misread. The headers come
 * from a seeded generator, so a failure names the seed that repeats it.
 */
import * as RNFS from '@dr.pogodin/react-native-fs';

import {
  readGGUFHeaderForMTP,
  readLocalGGUFEmbeddingTensors,
  readLocalGGUFHeaderSummary,
  readLocalGGUFTensorNames,
  readRemoteGGUFHeaderSummary,
} from '../ggufHeader';
import {
  FixtureType,
  GGUFFixture,
  layeredTensorEntries,
  localReadFor,
  rangeFetchFor,
  tensorInfoEntry,
  tensorInfoFile,
} from './ggufFixture';

const URL = 'https://host/file.gguf';
const PATH = '/models/file.gguf';
const SEEDS = Array.from({length: 12}, (_, i) => i + 1);

type Random = (min: number, max: number) => number;

/** Mulberry32: whole numbers from `min` to `max`, the same for each seed. */
const randomFor = (seed: number): Random => {
  let state = seed;
  return (min, max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const unit = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return min + Math.floor(unit * (max - min + 1));
  };
};

const randomText = (random: Random) =>
  Array.from({length: random(0, 12)}, () => 'aZ9._é漢'.charAt(random(0, 6)))
    .join('')
    .concat(random(0, 1) ? '😀' : '');

const randomKV = (fixture: GGUFFixture, random: Random, key: string) => {
  switch (random(0, 6)) {
    case 0:
      return fixture.kv(key, {
        type: FixtureType.STRING,
        value: randomText(random),
      });
    case 1:
      return fixture.kv(key, {
        type: FixtureType.UINT16,
        value: random(0, 65535),
      });
    case 2:
      return fixture.kv(key, {
        type: FixtureType.UINT64,
        value: random(0, 2 ** 40),
      });
    case 3:
      return fixture.kv(key, {type: FixtureType.BOOL, value: true});
    case 4:
      return fixture.kv(key, {type: FixtureType.FLOAT32, value: 0.5});
    case 5:
      return fixture.kv(key, {
        type: FixtureType.ARRAY,
        elemType: FixtureType.UINT32,
        values: Array.from({length: random(0, 6)}, () => random(0, 1000)),
      });
    default:
      return fixture.kv(key, {
        type: FixtureType.ARRAY,
        elemType: FixtureType.STRING,
        values: Array.from({length: random(0, 6)}, () => randomText(random)),
      });
  }
};

/** A valid header of a random GGUF version, with random KVs and tensors. */
const randomHeader = (random: Random): Uint8Array => {
  const fixture = new GGUFFixture(random(1, 3) as 1 | 2 | 3)
    .kv('general.architecture', {type: FixtureType.STRING, value: 'qwen35'})
    .kv('general.tags', {
      type: FixtureType.ARRAY,
      elemType: FixtureType.STRING,
      values: ['chat', randomText(random)],
    });
  for (let i = random(0, 4); i > 0; i--) {
    randomKV(fixture, random, `extra.${i}`);
  }
  fixture.kv('qwen35.block_count', {
    type: FixtureType.UINT32,
    value: random(1, 99),
  });
  if (random(0, 1)) {
    fixture.kv('qwen35.nextn_predict_layers', {
      type: FixtureType.UINT32,
      value: random(0, 3),
    });
  }
  for (let i = random(1, 4); i > 0; i--) {
    fixture.tensor(
      random(0, 3) ? `blk.${i - 1}.attn_q.weight` : `blk.${i}.nextn.eh.weight`,
      Array.from({length: random(1, 4)}, () => random(1, 4096)),
    );
  }
  return fixture.build();
};

/**
 * `RNFS.read` as Android runs it: 1 `InputStream.read`, which can return fewer
 * bytes than asked before the end of the file, and fails at the end.
 */
const androidReadFor =
  (bytes: Uint8Array, piece: (length: number) => number) =>
  async (path: string, length: number, position: number) => {
    if (position >= bytes.length) {
      throw new Error('bytesRead is -1');
    }
    return localReadFor(bytes)(path, piece(length), position);
  };

const mockRead = RNFS.read as jest.Mock;

const mtp = (bytes: Uint8Array, chunkSize?: number) =>
  readGGUFHeaderForMTP(URL, {
    fetchImpl: rangeFetchFor(bytes) as unknown as typeof fetch,
    chunkSize,
  });
const remote = (bytes: Uint8Array, chunkSize?: number) =>
  readRemoteGGUFHeaderSummary(URL, {
    fetchImpl: rangeFetchFor(bytes) as unknown as typeof fetch,
    chunkSize,
    inspectTensors: true,
  });
const local = (
  bytes: Uint8Array,
  chunkSize?: number,
  piece: (length: number) => number = length => length,
) => {
  mockRead.mockImplementation(androidReadFor(bytes, piece));
  return readLocalGGUFHeaderSummary(PATH, {chunkSize, inspectTensors: true});
};

describe('GGUF header properties', () => {
  afterEach(() => {
    mockRead.mockReset();
  });

  it.each(SEEDS)('rejects a header cut at any byte (seed %i)', async seed => {
    const bytes = randomHeader(randomFor(seed));
    await expect(remote(bytes)).resolves.toBeDefined();
    await expect(local(bytes)).resolves.toBeDefined();

    for (let end = 0; end < bytes.length; end++) {
      const cut = bytes.slice(0, end);
      await expect(remote(cut)).rejects.toThrow('gguf header truncated');
      if (end > 0) {
        await expect(local(cut)).rejects.toThrow('gguf header truncated');
      }
    }
  });

  // This probe stops at the first proof of draft layers, so a cut behind that
  // point does not matter to it.
  it.each(SEEDS)(
    'gives the MTP answer of the whole header or rejects the cut one (seed %i)',
    async seed => {
      const bytes = randomHeader(randomFor(seed));
      const whole = await mtp(bytes);

      let answered = false;
      for (let end = 0; end < bytes.length; end++) {
        const result = await mtp(bytes.slice(0, end)).catch((e: Error) => e);
        if (result instanceof Error) {
          expect(result.message).toBe('gguf header truncated');
          expect(answered).toBe(false);
        } else {
          expect(result).toEqual(whole);
          answered = true;
        }
      }
    },
  );

  it.each(SEEDS)('reads the same with any chunk size (seed %i)', async seed => {
    const random = randomFor(seed);
    const bytes = randomHeader(random);
    const whole = await remote(bytes);
    const wholeMtp = await mtp(bytes);

    for (let i = 0; i < 20; i++) {
      const chunkSize = random(1, bytes.length + 1);
      await expect(remote(bytes, chunkSize)).resolves.toEqual(whole);
      await expect(mtp(bytes, chunkSize)).resolves.toEqual(wholeMtp);
      await expect(local(bytes, chunkSize)).resolves.toEqual(whole);
    }
  });

  it.each(SEEDS)(
    'goes on after a local read shorter than asked (seed %i)',
    async seed => {
      const random = randomFor(seed);
      const bytes = randomHeader(random);
      const whole = await remote(bytes);
      const short = (length: number) => random(1, Math.min(length, 64));

      for (let i = 0; i < 20; i++) {
        await expect(local(bytes, undefined, short)).resolves.toEqual(whole);
        const cut = bytes.slice(0, random(1, bytes.length - 1));
        await expect(local(cut, undefined, short)).rejects.toThrow(
          'gguf header truncated',
        );
      }
    },
  );

  it('reports a local read that fails before any short read', async () => {
    mockRead.mockRejectedValue(new Error('EACCES'));
    await expect(readLocalGGUFHeaderSummary(PATH)).rejects.toThrow('EACCES');
  });

  it('rejects a tensor list cut at any byte', async () => {
    const {bytes, layout} = tensorInfoFile({
      entries: [
        tensorInfoEntry({name: 'token_embd.weight', dims: [64, 256]}),
        ...layeredTensorEntries(3).entries,
      ],
    });
    mockRead.mockImplementation(localReadFor(bytes));
    await expect(readLocalGGUFTensorNames(PATH, layout)).resolves.toHaveLength(
      4,
    );

    for (let end = 0; end < bytes.length; end++) {
      mockRead.mockImplementation(localReadFor(bytes.slice(0, end)));
      await expect(readLocalGGUFTensorNames(PATH, layout)).rejects.toThrow(
        'fewer bytes than requested',
      );
      await expect(readLocalGGUFEmbeddingTensors(PATH, layout)).rejects.toThrow(
        'fewer bytes than requested',
      );
    }
  });
});
