import {createHash} from 'crypto';
import {readFileSync} from 'fs';
import {join} from 'path';

import {initLlama} from 'llama.rn';
import rules from '../../../e2e/fixtures/catalog-check.json';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {defaultCompletionParams} from '../../utils/completionSettingsVersions';
import {type CatalogCheckConfig, runHeadless} from '../catalogCheck';

// Entries 2 to 5 take more than text, so they come with a projector. The 4th
// has no values of its maker. The 5th takes everything and names it in another
// order than the report.
jest.mock('../../../e2e/fixtures/verified-candidates.json', () => {
  const real = jest.requireActual(
    '../../../e2e/fixtures/verified-candidates.json',
  );
  const [text, image, audio, video, omni, ...rest] = real.models;
  const withProjector = (entry: object, kindsIn: string[]) => ({
    ...entry,
    kindsIn,
    projector: {
      hfRepo: 'maker/model-GGUF',
      hfFilename: 'mmproj-model.gguf',
      size: 77,
      sha256: 'c'.repeat(64),
      revision: 'd'.repeat(40),
    },
  });
  return {
    ...real,
    models: [
      text,
      withProjector(image, ['text', 'image']),
      withProjector(audio, ['text', 'audio']),
      {
        ...withProjector(video, ['text', 'video']),
        sampler: {temperature: 0.2, source: 'default'},
      },
      {
        ...withProjector(omni, ['video', 'audio', 'text', 'image']),
        thinking: 'none',
      },
      ...rest,
    ],
  };
});
// A file on the fake disk is its SHA-256. The server sends what was asked for,
// unless a test names another file.
const mockFiles = new Map<string, string>();
const mockResized = new Map<string, number>();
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
    size: mockResized.get(path) ?? mockSize(mockFiles.get(path)!),
    isFile: () => true,
  }),
  hash: async path => mockFiles.get(path),
  exists: async path => mockFiles.has(path) || path === 'external/long-answer',
  readDir: async () => mockStaged(),
  unlink: async path => mockFiles.delete(path),
}));
const [text, image, audio, video, omni] = models;
const mockProjector = image.projector as unknown as NonNullable<
  CatalogCheckConfig['models'][number]['projector']
>;
const mockSize = (sha256: string) =>
  [...models, mockProjector, ...Object.values(rules.media)].find(
    f => f.sha256 === sha256,
  )?.size;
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

type MediaKind = keyof typeof rules.media;
const MEDIA: MediaKind[] = ['image', 'audio', 'video'];
const mediaPath = {
  image: 'external/bench-source-test-image.png',
  audio: 'external/bench-source-test-audio.wav',
  video: 'external/bench-source-test-video.mp4',
};
const pushMedia = (...kinds: MediaKind[]) =>
  kinds.forEach(kind =>
    mockFiles.set(mediaPath[kind], rules.media[kind].sha256),
  );
const mediaLeft = () =>
  [...mockFiles.keys()].filter(p => p.startsWith('external/bench-source-'));
const report = () =>
  JSON.parse(mockFiles.get('external/benchmark-report-test.json')!);

const answer = 'The sky is blue. '.repeat(30).trim();
const thought = 'private thought';
type Part = {type: string};
type Turn = {messages: {content: string | Part[]}[]};
const mediaIn = ([{content}]: Turn['messages']) =>
  Array.isArray(content) ? content.filter(p => p.type !== 'text') : [];
let says: Record<string, string>;
const ctx = {
  getFormattedChat: jest.fn(),
  initMultimodal: jest.fn(),
  tokenize: jest.fn(async (value: string, _?: object) => ({
    tokens: value.split(' '),
  })),
  completion: jest.fn(),
  stopCompletion: jest.fn(),
  release: jest.fn(),
};
beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockResized.clear();
  mockServer.asked = [];
  mockServer.sends = {};
  says = {
    image_url: 'HOUSE',
    input_audio: 'Banana.',
    video_url: 'The word is "Train".',
  };
  // Like the engine: 1 path per picture, sound or clip in the message.
  ctx.getFormattedChat.mockImplementation(async messages => ({
    prompt: 'user turn',
    media_paths: mediaIn(messages).map(part => part.type),
  }));
  ctx.completion.mockImplementation(async ({messages}: Turn) => ({
    content: says[mediaIn(messages)[0]?.type] ?? answer,
    stopped_eos: true,
    timings: {predicted_per_second: 7.5},
  }));
  ctx.initMultimodal.mockResolvedValue(true);
  ctx.release.mockResolvedValue(undefined);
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
  expect(report().replies[0]).not.toHaveProperty('hit');
  expect(ctx.initMultimodal).not.toHaveBeenCalled();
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
  pushMedia('image');
  await runHeadless('test');
  expect(report()).toMatchObject({outcome: 'complete', cleanup: true});
  // The pinned version of each file, like a download in the app.
  expect(mockServer.asked).toEqual([
    expect.stringContaining(
      `${image.hfModelId}/resolve/${image.revision}/${image.filename}`,
    ),
    expect.stringContaining(
      `maker/model-GGUF/resolve/${mockProjector.revision}/mmproj-model.gguf`,
    ),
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
  pushMedia('image');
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

it.each<[MediaKind, (typeof models)[number], object]>([
  ['image', image, {type: 'image_url', image_url: {url: mediaPath.image}}],
  [
    'audio',
    audio,
    {type: 'input_audio', input_audio: {format: 'wav', url: mediaPath.audio}},
  ],
  ['video', video, {type: 'video_url', video_url: {url: mediaPath.video}}],
])(
  'loads the projector and sends 1 request with 1 %s',
  async (kind, entry, part) => {
    push(configFor(entry));
    pushMedia(kind);
    await runHeadless('test');
    expect(ctx.initMultimodal.mock.calls).toEqual([
      [
        {
          path: `external/long-answer/${mockProjector.sha256}.gguf`,
          use_gpu: false,
          image_max_tokens: 512,
        },
      ],
    ]);
    expect(ctx.completion).toHaveBeenCalledTimes(2);
    const [text1, media] = ctx.completion.mock.calls.map(([turn]) => turn);
    expect(mediaIn(text1.messages)).toEqual([]);
    const {prompt, maxTokens} = rules.media[kind];
    expect(media).toMatchObject({
      messages: [{role: 'user', content: [{type: 'text', text: prompt}, part]}],
      n_predict: maxTokens,
    });
    // The tokens of the file count as prompt tokens.
    expect(ctx.tokenize).toHaveBeenLastCalledWith('user turn', {
      media_paths: [(part as Part).type],
    });
    expect(report()).toMatchObject({
      outcome: 'complete',
      cleanup: true,
      replies: [{kind: 'text'}, {kind, hit: true, stop: 'model_end'}],
    });
    expect(mediaLeft()).toEqual([]);
  },
);

it("asks for every reply with the values the model's maker recommends", async () => {
  push(configFor(image));
  pushMedia('image');
  await runHeadless('test');
  const {temperature, top_p, top_k, min_p, repeat_penalty, presence_penalty} =
    image.sampler!;
  expect(presence_penalty).toBeGreaterThan(0);
  const recommended = expect.objectContaining({
    ...{temperature, top_p, top_k, min_p},
    penalty_repeat: repeat_penalty,
    penalty_present: presence_penalty,
  });
  expect(ctx.completion.mock.calls.map(([turn]) => turn)).toEqual([
    recommended,
    recommended,
  ]);
});

it("keeps the app's own values for an entry without values of its maker", async () => {
  push(configFor(video));
  pushMedia('video');
  await runHeadless('test');
  const {temperature, top_p, top_k, min_p, penalty_repeat, penalty_present} =
    defaultCompletionParams;
  expect(ctx.completion).toHaveBeenCalledTimes(2);
  expect(ctx.completion.mock.calls[0][0]).toMatchObject({
    ...{temperature, top_p, top_k, min_p, penalty_repeat, penalty_present},
  });
});

it('asks for text, image, audio and video in this order, and writes no word of it', async () => {
  push(configFor(omni));
  pushMedia(...MEDIA);
  await runHeadless('test');
  const {replies} = report();
  expect(replies.map(({kind}: {kind: string}) => kind)).toEqual([
    'text',
    ...MEDIA,
  ]);
  expect(JSON.stringify(replies)).not.toMatch(/house|banana|train|external/i);
});

it.each<[string, () => unknown]>([
  ['another hash', () => mockFiles.set(mediaPath.audio, 'f'.repeat(64))],
  ['another size', () => mockResized.set(mediaPath.audio, 1)],
  ['no file', () => mockFiles.delete(mediaPath.audio)],
])('stops before the download on a media file with %s', async (_, spoil) => {
  push(configFor(omni));
  pushMedia(...MEDIA);
  spoil();
  await runHeadless('test');
  expect(report()).toMatchObject({
    outcome: 'error:media',
    cleanup: true,
    replies: [],
  });
  expect(mockServer.asked).toEqual([]);
  expect(initLlama).not.toHaveBeenCalled();
  expect(mediaLeft()).toEqual([]);
});

it.each([
  ['house', true],
  ['The word is **"HOUSE"**.', true],
  ['warehouse', false],
  ['houses', false],
  ['Train', false],
  ['', false],
  ['<think>It says house.</think>I cannot read it.', false],
])('answers %j to the picture: hit is %s', async (content, hit) => {
  says.image_url = content;
  push(configFor(image));
  pushMedia('image');
  await runHeadless('test');
  expect(report().replies[1]).toMatchObject({kind: 'image', hit});
});

// The host fails such an entry. Without these counts it could not.
it('counts the thinking of an entry that must not think, in every reply', async () => {
  expect(omni.thinking).toBe('none');
  ctx.completion.mockImplementation(async (_, send) => {
    send({token: 'a', reasoning_content: 'a house', content: 'It is empty.'});
    return {content: 'It is empty.', stopped_eos: true};
  });
  push(configFor(omni));
  pushMedia(...MEDIA);
  await runHeadless('test');
  expect(report().replies).toEqual([
    expect.objectContaining({kind: 'text', thinkingTokens: 2}),
    ...MEDIA.map(kind =>
      expect.objectContaining({kind, thinkingTokens: 2, hit: false}),
    ),
  ]);
});

it.each<[string, string, () => unknown]>([
  [
    'the config is refused',
    'error:config',
    () => push({...configFor(omni), mode: 'long_answer'}),
  ],
  [
    'the server sends another model',
    'error:download',
    () => (mockServer.sends = {[omni.sha256]: 'e'.repeat(64)}),
  ],
  [
    'the model does not load',
    'error:load',
    () => (initLlama as jest.Mock).mockRejectedValue(new Error('load')),
  ],
  [
    'the projector does not load',
    'error:load',
    () => ctx.initMultimodal.mockResolvedValue(false),
  ],
  [
    'the engine drops the file from the message',
    'error:answer',
    () =>
      ctx.getFormattedChat.mockResolvedValue({prompt: 'a', media_paths: []}),
  ],
  [
    'a reply breaks off',
    'error:answer',
    () => ctx.completion.mockResolvedValue({content: '', interrupted: true}),
  ],
  [
    'the model does not unload',
    'error:cleanup',
    () => ctx.release.mockRejectedValue(new Error('release')),
  ],
])('removes the media files when %s', async (_, outcome, spoil) => {
  push(configFor(omni));
  pushMedia(...MEDIA);
  spoil();
  await runHeadless('test');
  expect(report().outcome).toBe(outcome);
  expect(mediaLeft()).toEqual([]);
});

it('gives a slow phone minutes to read a picture, and still ends a stuck one', async () => {
  jest.useFakeTimers();
  try {
    let end = (_: object) => {};
    ctx.completion.mockImplementation(({messages}: Turn) =>
      mediaIn(messages).length
        ? new Promise(resolve => (end = resolve))
        : Promise.resolve({content: answer, stopped_eos: true}),
    );
    ctx.stopCompletion.mockImplementation(async () =>
      end({content: '', interrupted: true}),
    );
    push(configFor(image));
    pushMedia('image');
    const run = runHeadless('test');
    await jest.advanceTimersByTimeAsync(9 * 60 * 1000);
    expect(ctx.completion).toHaveBeenCalledTimes(2);
    expect(ctx.stopCompletion).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2 * 60 * 1000);
    await run;
    expect(report()).toMatchObject({
      outcome: 'error:answer',
      replies: [{kind: 'text'}, {kind: 'image', stop: 'stalled', hit: false}],
    });
  } finally {
    ctx.stopCompletion.mockReset();
    jest.useRealTimers();
  }
});

it('pins the media files of the repository, each with its own word', () => {
  for (const {file, size, sha256, prompt, expect: word} of Object.values(
    rules.media,
  )) {
    const data = readFileSync(
      join(__dirname, '../../../e2e/fixtures/catalog-media', file),
    );
    expect(data.length).toBe(size);
    expect(createHash('sha256').update(data).digest('hex')).toBe(sha256);
    expect(size).toBeLessThan(1_000_000);
    expect(prompt.toLowerCase()).not.toContain(word);
  }
  const words = Object.values(rules.media).map(media => media.expect);
  expect(new Set(words).size).toBe(MEDIA.length);
});
