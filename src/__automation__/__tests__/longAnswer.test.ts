import {initLlama} from 'llama.rn';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {LONG_ANSWER_PROMPTS} from '../../utils/longAnswerProof';
import {runHeadless} from '../longAnswer';

jest.mock('../../specs/NativeDownloadModule', () => ({
  getActiveDownloads: async () => [],
}));
jest.mock('@dr.pogodin/react-native-fs', () => ({
  ExternalDirectoryPath: 'external',
  DocumentDirectoryPath: 'internal',
  readFile: async path => mockFiles.get(path),
  writeFile: async (path, value) => mockFiles.set(path, value),
  mkdir: async () => {},
  stat: async () => ({size: mockPin.size, isFile: () => true}),
  hash: async () => mockPin.sha256,
  exists: async path => mockFiles.has(path) || path === 'external/long-answer',
  readDir: async () =>
    [...mockFiles.keys()].filter(p => p.startsWith('external/long-answer/')),
  moveFile: async (src, dest) => {
    mockFiles.set(dest, 'gguf');
    mockFiles.delete(src);
  },
  unlink: async path => mockFiles.delete(path),
}));
const mockFiles = new Map<string, string>();
const mockPin = models[0];
const config = {
  mode: 'long_answer',
  runId: 'test',
  preseeded: true,
  models: [{...mockPin, quants: [mockPin]}],
  prompts: LONG_ANSWER_PROMPTS,
  maxTokens: 3200,
  stopAtChars: 6000,
  backends: ['cpu'],
};
const report = () =>
  JSON.parse(mockFiles.get('external/benchmark-report-test.json')!);
const source = 'external/bench-source-test.gguf';
const answer = 'answer '.repeat(900);
const ctx = {
  getFormattedChat: async () => ({prompt: 'hello'}),
  tokenize: async () => ({tokens: [1, 2]}),
  completion: jest.fn(),
  stopCompletion: jest.fn(),
  release: jest.fn(),
};
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockFiles.clear();
  mockFiles.set('external/bench-config.json', JSON.stringify(config));
  mockFiles.set(source, 'gguf');
  (initLlama as jest.Mock).mockResolvedValue(ctx);
});
afterEach(() => {
  jest.useRealTimers();
});
it('refuses unrelated files and stale launches', async () => {
  const foreign = 'external/long-answer/other.gguf';
  mockFiles.set(foreign, 'other');
  await runHeadless('stale');
  expect(mockFiles.size).toBe(3);
  await runHeadless('test');
  expect(report().cleanup).toBe(false);
  expect(mockFiles.has(source) && mockFiles.has(foreign)).toBe(true);
  expect(initLlama).not.toHaveBeenCalled();
});
it('caps 3 streams, releases the model, and stores counts only', async () => {
  ctx.completion.mockImplementation(async (_, send) => {
    send({token: 'a', content: answer});
    return {
      interrupted: true,
      content: answer,
      timings: {predicted_per_second: 3},
    };
  });
  const task = runHeadless('test');
  await jest.advanceTimersByTimeAsync(120001);
  await task;
  expect(ctx.stopCompletion).toHaveBeenCalledTimes(3);
  expect(report()).toMatchObject({
    outcome: 'complete',
    cleanup: true,
    sha256: mockPin.sha256,
  });
  expect(report().runs.map(r => r.chars)).toEqual([6000, 6000, 6000]);
  expect(JSON.stringify(report())).not.toContain('answer ');
  expect(ctx.release).toHaveBeenCalledTimes(1);
});
it('never certifies a streamed answer after native failure', async () => {
  ctx.completion.mockImplementation(async (_, send) => {
    send({token: 'a', content: answer});
    throw new Error('failed');
  });
  await runHeadless('test');
  expect(report()).toMatchObject({
    outcome: 'error:answer',
    cleanup: true,
    runs: [],
  });
});
it('stops after 120 s without a token', async () => {
  ctx.completion.mockImplementation(
    () =>
      new Promise(resolve => {
        ctx.stopCompletion.mockImplementationOnce(() =>
          resolve({interrupted: true, content: ''}),
        );
      }),
  );
  const task = runHeadless('test');
  await jest.advanceTimersByTimeAsync(120001);
  await task;
  expect(report().runs[0].stop).toBe('stalled');
  expect(report().outcome).toBe('error:answer');
});

it("asks all 3 questions with the values the model's maker recommends", async () => {
  ctx.completion.mockResolvedValue({content: answer, stopped_eos: true});
  const run = runHeadless('test');
  await jest.advanceTimersByTimeAsync(120001);
  await run;
  const {temperature, top_k, repeat_penalty} = mockPin.sampler!;
  const recommended = expect.objectContaining({
    ...{temperature, top_k},
    penalty_repeat: repeat_penalty,
  });
  expect(ctx.completion.mock.calls.map(([turn]) => turn)).toEqual([
    recommended,
    recommended,
    recommended,
  ]);
});

it('finishes all 3 turns at the native token cap', async () => {
  ctx.completion.mockResolvedValue({
    content: answer.slice(0, 5391),
    stopped_limit: 1,
    tokens_predicted: 2399,
  });
  const run = runHeadless('test');
  await jest.advanceTimersByTimeAsync(120001);
  await run;
  expect(report().runs).toHaveLength(3);
  expect(report().runs[0]).toMatchObject({stop: 'limit', tokenLimit: 2400});
});

it('records stalled row even when interrupted native completion omits content', async () => {
  ctx.completion.mockImplementation(
    () =>
      new Promise(resolve => {
        ctx.stopCompletion.mockImplementationOnce(() =>
          resolve({interrupted: true, text: ''}),
        );
      }),
  );
  const task = runHeadless('test');
  await jest.advanceTimersByTimeAsync(120001);
  await task;
  expect(report().runs).toHaveLength(1);
  expect(report().runs[0].stop).toBe('stalled');
  expect(report().outcome).toBe('error:answer');
});

it('does not exit benchmark mode or run cleanup when enterBenchmarkMode rejects', async () => {
  const {modelStore} = require('../../store');
  const enterSpy = jest
    .spyOn(modelStore, 'enterBenchmarkMode')
    .mockRejectedValueOnce(new Error('enter failed'));
  const exitSpy = jest.spyOn(modelStore, 'exitBenchmarkMode');
  try {
    await runHeadless('test');
    expect(exitSpy).not.toHaveBeenCalled();
    expect(report().cleanup).toBe(false);
    expect(report().outcome).toBe('error:download');
  } finally {
    enterSpy.mockRestore();
    exitSpy.mockRestore();
  }
});

it('removes both files a stopped run left behind', async () => {
  const left = ['a', 'b'].map(c => c.repeat(64));
  mockFiles.set('internal/long-answer-owner', left.join('\n'));
  for (const hash of left) {
    mockFiles.set(`external/long-answer/${hash}.gguf`, 'gguf');
  }
  ctx.completion.mockRejectedValue(new Error('failed'));
  await runHeadless('test');
  expect(report()).toMatchObject({outcome: 'error:answer', cleanup: true});
  expect([...mockFiles.keys()].sort()).toEqual([
    'external/bench-config.json',
    'external/benchmark-report-test.json',
  ]);
});
