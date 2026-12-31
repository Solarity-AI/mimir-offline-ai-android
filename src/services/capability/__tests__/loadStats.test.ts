import {
  latestLoadStats,
  LOAD_STATS_MAX_ENTRIES,
  MIN_ANSWER_TOKENS,
  withAnswer,
  withLoad,
  type LoadStats,
} from '../loadStats';

const load = (over: Partial<LoadStats> = {}) => ({
  modelId: 'a',
  backend: 'cpu' as const,
  nGpuLayers: 0,
  nCtx: 4096,
  nThreads: 4,
  loadMs: 1500,
  ...over,
});
const answer = (speed: number, tokens = 100) => ({
  predicted_per_second: speed,
  predicted_n: tokens,
});

describe('load stats', () => {
  it('keeps 1 entry per model and settings, with the newest load last', () => {
    let stats = withLoad([], load());
    stats = withLoad(stats, load({backend: 'opencl', nGpuLayers: 99}));
    stats = withLoad(stats, load({modelId: 'b'}));
    stats = withLoad(stats, load({loadMs: 900}));

    expect(stats).toHaveLength(3);
    expect(latestLoadStats(stats, 'a')).toMatchObject({
      backend: 'cpu',
      loadMs: 900,
    });
    expect(latestLoadStats(stats, 'unknown')).toBeUndefined();
  });

  it('averages the answers of the last used settings only', () => {
    let stats = withLoad([], load());
    stats = withAnswer(stats, 'a', answer(10));
    stats = withAnswer(stats, 'a', answer(20));
    stats = withLoad(stats, load({nCtx: 2048}));
    stats = withAnswer(stats, 'a', answer(40));

    expect(stats.map(s => [s.nCtx, s.tokensPerSecond, s.answers])).toEqual([
      [4096, 15, 2],
      [2048, 40, 1],
    ]);
    expect(withLoad(stats, load())[1]).toMatchObject({
      tokensPerSecond: 15,
      answers: 2,
    });
  });

  it('lets an old average follow a lasting change', () => {
    let stats = withLoad([], load());
    for (let i = 0; i < 500; i++) {
      stats = withAnswer(stats, 'a', answer(10));
    }
    for (let i = 0; i < 100; i++) {
      stats = withAnswer(stats, 'a', answer(20));
    }
    expect(stats[0].tokensPerSecond).toBeGreaterThan(19);
  });

  it.each([
    ['no timings', undefined],
    ['no speed', {predicted_n: 100}],
    ['an endless speed', answer(Infinity)],
    ['a negative speed', answer(-1)],
    ['a very short answer', answer(500, MIN_ANSWER_TOKENS - 1)],
  ])('ignores %s', (_name, timings) => {
    const stats = withLoad([], load());
    expect(withAnswer(stats, 'a', timings)).toEqual(stats);
  });

  it('ignores the answer of a model that never loaded', () => {
    expect(withAnswer([], 'a', answer(10))).toEqual([]);
  });

  it('drops the oldest entries when the list is full', () => {
    let stats: LoadStats[] = [];
    for (let i = 0; i <= LOAD_STATS_MAX_ENTRIES; i++) {
      stats = withLoad(stats, load({modelId: `m${i}`}));
    }
    expect(stats).toHaveLength(LOAD_STATS_MAX_ENTRIES);
    expect(stats[0].modelId).toBe('m1');
  });
});
