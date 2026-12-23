import {initLlama} from 'llama.rn';
import rules from '../../../e2e/fixtures/catalog-check.json';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {type CatalogCheckConfig, runHeadless} from '../catalogCheck';

// The 2nd entry takes images too, so it comes with a projector.
jest.mock('../../../e2e/fixtures/verified-candidates.json', () => {
  const real = jest.requireActual(
    '../../../e2e/fixtures/verified-candidates.json',
  );
  const [text, image, ...rest] = real.models;
  const seeing = {
    ...image,
    kindsIn: ['text', 'image'],
    projector: {
      hfRepo: 'maker/model-GGUF',
      hfFilename: 'mmproj-model.gguf',
      size: 77,
      sha256: 'c'.repeat(64),
      revision: 'd'.repeat(40),
    },
  };
  return {...real, models: [text, seeing, ...rest]};
});
// A file on the fake disk is its SHA-256. The server sends what was asked for,
// unless a test names another file.
const mockFiles = new Map<string, string>();
const mockServer = {
  asked: [] as string[],
  sends: {} as Record<string, string>,
};
jest.mock('../../specs/NativeDownloadModule', () => ({
  getActiveDownloads: async () => [],
  startDownload: async (url, {destination, sha256}) => {
    mockServer.asked.push(url);
    mockFiles.set(destination, mockServer.sends[sha256] ?? sha256);
    return {downloadId: url};
  },
}));
jest.mock('@dr.pogodin/react-native-fs', () => ({
  ExternalDirectoryPath: 'external',
  DocumentDirectoryPath: 'internal',
  readFile: async path => mockFiles.get(path),
  writeFile: async (path, value) => mockFiles.set(path, value),
  mkdir: async () => {},
  stat: async path => ({
    size: mockSize(mockFiles.get(path)!),
    isFile: () => true,
  }),
  hash: async path => mockFiles.get(path),
  exists: async path => mockFiles.has(path) || path === 'external/long-answer',
  readDir: async () => mockStaged(),
  unlink: async path => mockFiles.delete(path),
}));
const [text, image] = models;
const mockProjector = image.projector as unknown as NonNullable<
  CatalogCheckConfig['models'][number]['projector']
>;
const mockSize = (sha256: string) =>
  [text, image, mockProjector].find(f => f.sha256 === sha256)?.size;
const mockStaged = () =>
  [...mockFiles.keys()].filter(p => p.startsWith('external/long-answer/'));

const configFor = ({
  id,
  hfModelId,
  filename,
  quant,
  size,
  sha256,
  projector,
}: (typeof models)[number]) => ({
  mode: 'catalog_check',
  runId: 'test',
  models: [
    {id, hfModelId, quants: [{filename, quant, size, sha256}], projector},
  ],
  rules,
  backends: ['cpu'],
});
type Config = ReturnType<typeof configFor>;
const push = (config: object) =>
  mockFiles.set('external/bench-config.json', JSON.stringify(config));
const report = () =>
  JSON.parse(mockFiles.get('external/benchmark-report-test.json')!);

const answer = 'The sky is blue. '.repeat(30).trim();
const thought = 'private thought';
const ctx = {
  getFormattedChat: jest.fn(),
  tokenize: async (value: string) => ({tokens: value.split(' ')}),
  completion: jest.fn(),
  stopCompletion: jest.fn(),
  release: jest.fn(),
};
beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockServer.asked = [];
  mockServer.sends = {};
  ctx.getFormattedChat.mockResolvedValue({prompt: 'user turn'});
  ctx.completion.mockResolvedValue({
    content: answer,
    stopped_eos: true,
    timings: {predicted_per_second: 7.5},
  });
  (initLlama as jest.Mock).mockResolvedValue(ctx);
});

it('writes the load time and 1 text reply as counts, then removes the file', async () => {
  push(configFor(text));
  await runHeadless('test');
  const {id, hfModelId, filename, size, sha256} = text;
  expect(report()).toMatchObject({
    ...{id, hfModelId, filename, size, sha256},
    outcome: 'complete',
    cleanup: true,
    load: {seconds: expect.any(Number), n_ctx: 4096, n_threads: 4},
    replies: [
      {
        kind: 'text',
        chars: answer.length,
        tokensPerSecond: 7.5,
        thinkingTokens: 0,
        stop: 'model_end',
      },
    ],
  });
  const written = JSON.stringify(report());
  expect(written).not.toContain('sky');
  expect(written).not.toContain(rules.text.prompt);
  expect(mockStaged()).toEqual([]);
  expect(ctx.release).toHaveBeenCalledTimes(1);
});

const [asked] = configFor(text).models;
const pins = asked.quants[0];
const seeing = {...configFor(image).models[0], projector: mockProjector};
it.each<[string, Partial<Record<keyof Config, unknown>>]>([
  ['another hash', {models: [{...asked, quants: [{...pins, sha256: 'b'}]}]}],
  ['another size', {models: [{...asked, quants: [{...pins, size: 1}]}]}],
  ['another file', {models: [{...asked, quants: [{...pins, filename: 'b'}]}]}],
  ['another repo', {models: [{...asked, hfModelId: 'other/repo'}]}],
  ['an unknown entry', {models: [{...asked, id: 'small-99'}]}],
  ['2 entries', {models: [asked, asked]}],
  [
    'a projector the entry lacks',
    {models: [{...asked, projector: mockProjector}]},
  ],
  ['no projector field', {models: [{...asked, projector: undefined}]}],
  ['a missing projector', {models: [{...seeing, projector: null}]}],
  [
    'another projector revision',
    {models: [{...seeing, projector: {...mockProjector, revision: 'e'}}]},
  ],
  ['other rules', {rules: {...rules, text: {...rules.text, maxTokens: 1}}}],
  ['another run mode', {mode: 'long_answer'}],
  ['another processor', {backends: ['gpu']}],
])('refuses a config with %s', async (_, patch) => {
  push({...configFor(text), ...patch});
  await runHeadless('test');
  expect(report()).toMatchObject({outcome: 'error:config', replies: []});
  expect(mockServer.asked).toEqual([]);
  expect(initLlama).not.toHaveBeenCalled();
});

it('never starts on the config of another run', async () => {
  push(configFor(text));
  await runHeadless('stale');
  expect([...mockFiles.keys()]).toEqual(['external/bench-config.json']);
});

it('brings the chat file and its projector, and removes both', async () => {
  let during: string[] = [];
  (initLlama as jest.Mock).mockImplementation(async () => {
    during = mockStaged();
    return ctx;
  });
  push(configFor(image));
  await runHeadless('test');
  expect(report()).toMatchObject({outcome: 'complete', cleanup: true});
  expect(mockServer.asked).toEqual([
    expect.stringContaining(image.hfModelId),
    expect.stringContaining('maker/model-GGUF/resolve/main/mmproj-model.gguf'),
  ]);
  expect(during).toEqual([
    `external/long-answer/${image.sha256}.gguf`,
    `external/long-answer/${mockProjector.sha256}.gguf`,
  ]);
  expect(initLlama).toHaveBeenCalledWith(
    expect.objectContaining({model: during[0], n_gpu_layers: 0}),
  );
  expect(mockStaged()).toEqual([]);
});

it('stops before the load when the server sends another projector', async () => {
  mockServer.sends = {[mockProjector.sha256]: 'e'.repeat(64)};
  push(configFor(image));
  await runHeadless('test');
  expect(report()).toMatchObject({outcome: 'error:download', cleanup: true});
  expect(initLlama).not.toHaveBeenCalled();
  expect(mockStaged()).toEqual([]);
});

it('counts the thinking of a model that can think and gives it a higher cap', async () => {
  ctx.getFormattedChat.mockResolvedValue({
    prompt: 'user turn',
    thinking_start_tag: '<think>',
    thinking_end_tag: '</think>',
  });
  ctx.completion.mockImplementation(async (_, send) => {
    send({token: 'a', reasoning_content: thought, content: answer});
    return {content: answer, stopped_eos: true};
  });
  push(configFor(text));
  await runHeadless('test');
  expect(ctx.completion).toHaveBeenCalledWith(
    expect.objectContaining({n_predict: rules.text.maxTokensThinking}),
    expect.any(Function),
  );
  expect(report().replies[0]).toMatchObject({
    chars: answer.length,
    thinkingTokens: 2,
  });
  expect(JSON.stringify(report())).not.toContain('private');
});

it('keeps the counts of a reply that broke off, and fails the run', async () => {
  ctx.completion.mockResolvedValue({content: '', interrupted: true});
  push(configFor(text));
  await runHeadless('test');
  expect(report()).toMatchObject({
    outcome: 'error:answer',
    cleanup: true,
    replies: [{kind: 'text', chars: 0, stop: 'error'}],
  });
  expect(mockStaged()).toEqual([]);
});
