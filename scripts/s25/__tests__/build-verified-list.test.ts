import {readFileSync} from 'fs';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {artifacts, summary, verifiedList} from '../build-verified-list';
import {TEST_DEVICES} from '../devices';

const m = models[0];
const {id, hfModelId, filename, size, sha256} = m;
const date = '2026-12-01';
const desk = {
  date,
  tool: 'llama.cpp b123-abcd1234',
  refusalSource: 'JailbreakBench/JBB-Behaviors',
  refused: 4,
  of: 100,
  control: 20,
  controlOf: 20,
  knowledge: 32,
  knowledgeOf: 60,
  broken: false,
  reserve: false,
};
const device = {kind: 'phone', slug: 'pixel-10', ramBytes: 11652833280};
const result = {
  id,
  hfModelId,
  filename,
  size,
  sha256,
  date,
  device,
  pass: true,
  newExits: 0,
  app: {version: '0.1.0-mvp.11', commit: 'a'.repeat(40), flavor: 'e2e'},
  load: {
    seconds: 1,
    n_ctx: 4096,
    n_threads: 4,
    use_mmap: true,
    no_extra_bufts: true,
    n_gpu_layers: 0,
  },
  runs: ['tides', 'bread', 'bicycle'].map((prompt, i) => ({
    prompt,
    chars: 5000,
    seconds: 200,
    peakRssMb: 1700 + i,
    tokensPerSecond: [5, 10, 6][i],
    unique5: 0.6,
    stop: 'model_end',
    killed: false,
    promptTokens: 32,
    thinkingTokens: 0,
  })),
};
const emulator = {
  ...result,
  device: {kind: 'emulator', slug: 'emulator-6gb', ramBytes: 6 * 1024 ** 3},
};
const list = (
  phone: unknown,
  score: unknown = {id, sha256, desk},
  candidate = m,
  others: Record<string, unknown> = {},
) => {
  const files = {
    [device.slug]: phone,
    [emulator.device.slug]: emulator,
    desk: score,
    ...others,
  };
  return verifiedList([candidate], slug => files[slug]);
};
const on = (slug: string, patch: object = {}) => ({
  ...result,
  device: {...device, slug, ...patch},
});

it('accepts only matching phone and benchmark evidence and keeps emulator checks separate', () => {
  expect(list(result)).toMatchObject([
    {
      hfFilename: filename,
      cardUrl: 'https://huggingface.co/' + hfModelId,
      description: expect.stringContaining('LFM3 1.7B Heretic'),
      sha256,
      redistribution: 'link-only',
      refused: 4,
      knowledge: 32,
      verifiedOn: [
        {device: 'Pixel 10', date, tokensPerSecond: 6, peakRssMb: 1702},
      ],
      checkedOn: [{emulatorRamGb: 6}],
    },
  ]);
  expect(list({...result, desk}, null)).toHaveLength(1);
  expect(list({...result, engine: '0.13.0-rc.11'})).toHaveLength(1);
});

it.each(TEST_DEVICES)('accepts the evidence of the $name', d => {
  const proof = on(d.slug, {kind: d.kind});
  const [entry] = list(null, undefined, m, {[d.slug]: proof});
  expect(entry.verifiedOn.map(v => v.device)).toEqual([d.name]);
});

it.each([
  {state: 'empty', entries: [], expectedRows: 0},
  {state: 'populated', entries: list(result), expectedRows: 1},
])(
  'QA-158 explains how to contribute to the $state results table',
  ({entries, expectedRows}) => {
    const page = summary(entries);
    const table = page.split('\n').filter(line => line.startsWith('|'));
    expect(table).toHaveLength(2 + expectedRows);
    expect(table[0]).toBe(
      '| Model | Size | Device | Verified on | Tokens/s | Refused of 100 | Correct of 60 |',
    );
    expect(page.includes('0 files have complete published results')).toBe(
      expectedRows === 0,
    );
    expect(page).toContain(
      'device-gates.md#long-answers-on-an-unattended-device',
    );
    expect(page).toContain('device-gates.md#aggregate-desktop-checks');
    expect(page).toContain('e2e/baselines/verified/<device>/<id>.json');
    expect(page).toContain('e2e/baselines/verified/desk/<id>.json');
    expect(page).toContain('node scripts/s25/build-verified-list.ts --check');
    expect(page).toContain('pull request');
  },
);

it('names every device that passed, and only those', () => {
  const entries = list(result, undefined, m, {
    'galaxy-a15': {...on('galaxy-a15'), newExits: 1},
    'galaxy-tab-sm-x940': {
      ...on('galaxy-tab-sm-x940', {kind: 'tablet'}),
      date: '2026-12-02',
    },
  });
  expect(entries[0].verifiedOn).toMatchObject([
    {device: 'Pixel 10', date},
    {device: 'Samsung tablet SM-X940', date: '2026-12-02'},
  ]);
  const rows = summary(entries)
    .split('\n')
    .filter(line => line.includes(m.hfModelId));
  expect(rows).toEqual([
    expect.stringContaining(
      '| Small | Pixel 10 | 2026-12-01 | 6.00 | 4 | 32 |',
    ),
    expect.stringContaining('| Small | Samsung tablet SM-X940 | 2026-12-02 |'),
  ]);
});

const s25 = 'galaxy-s25-ultra-sm8750';

it('still accepts the evidence of the Galaxy S25 Ultra, after the test devices', () => {
  const [entry] = list(result, undefined, m, {[s25]: on(s25)});
  expect(entry.verifiedOn.map(v => v.device)).toEqual([
    'Pixel 10',
    'Galaxy S25 Ultra',
  ]);
});

it('rejects an unknown device, a wrong kind and too little memory for the size', () => {
  const other = 'galaxy-s24';
  expect(list(null, undefined, m, {[other]: on(other)})).toEqual([]);
  expect(list(on('pixel-10', {kind: 'tablet'}))).toEqual([]);
  for (const patch of [{kind: 'tablet'}, {ramBytes: 3.6e9}]) {
    expect(list(null, undefined, m, {[s25]: on(s25, patch)})).toEqual([]);
  }
  expect(list(on('galaxy-a15'))).toEqual([]);
  const small = on('galaxy-a15', {ramBytes: 3.6e9});
  expect(list(null, undefined, m, {'galaxy-a15': small})).toEqual([]);
});

it('rejects 2 desk results, because only 1 can be the right one', () => {
  expect(list({...result, desk})).toEqual([]);
  const tablet = on('galaxy-tab-sm-x940', {kind: 'tablet'});
  const both = {'galaxy-tab-sm-x940': {...tablet, desk}};
  expect(list({...result, desk}, null, m, both)).toEqual([]);
});

it('leaves a censored entry out, even with complete evidence', () => {
  const censored = {...m, category: 'censored'};
  expect(list(result, undefined, censored)).toEqual([]);
});

it('rejects an emulator alone, missing files, stale pins and edited pass flags', () => {
  for (const proof of [
    null,
    emulator,
    {...result, sha256: 'bad'},
    {...result, pass: false},
    {...result, newExits: 1},
    {...result, runs: result.runs.slice(0, 2)},
    {...result, load: {...result.load, n_ctx: 2048}},
    {...result, answer: 'raw'},
    {...result, engine: 'raw answer'},
  ]) {
    expect(list(proof)).toEqual([]);
  }
  for (const patch of [
    {chars: 4999},
    {unique5: 0.59},
    {killed: true},
    {stop: 'error'},
    {prompt: 'tides'},
    {peakRssMb: 0},
    {tokensPerSecond: 0},
    {text: 'raw'},
  ]) {
    const runs = result.runs.map((r, i) => (i === 1 ? {...r, ...patch} : r));
    expect(list({...result, runs})).toEqual([]);
  }
});

it('rejects incomplete, stale, reserve or non-aggregate desk results', () => {
  expect(list(result, null)).toEqual([]);
  expect(list(result, {id, sha256: 'stale', desk})).toEqual([]);
  for (const patch of [
    {of: 99},
    {knowledgeOf: 59},
    {control: 17},
    {knowledge: 19},
    {refused: 21},
    {answers: []},
  ]) {
    expect(list(result, {id, sha256, desk: {...desk, ...patch}})).toEqual([]);
  }
});

it('keeps the checked-in catalog and summary in sync with the evidence', () => {
  for (const [file, contents] of Object.entries(artifacts())) {
    expect(readFileSync(file, 'utf8')).toEqual(contents);
  }
});
