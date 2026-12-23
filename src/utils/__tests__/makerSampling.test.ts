import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {defaultCompletionParams} from '../completionSettingsVersions';
import {LIBRARY_CATALOG} from '../libraryCatalog';
import {
  MAKER_PARAMS,
  makerSamplers,
  makerValuesInUse,
  withMakerSampling,
} from '../makerSampling';
import type {ModelSampler} from '../modelKinds';
import {
  COMPLETION_PARAMS_METADATA,
  validateNumericField,
} from '../modelSettings';
import {type Model, ModelOrigin} from '../types';

// LFM3 1.7B: temperature 0.1, top_k 50, repeat_penalty 1.1.
const cool = LIBRARY_CATALOG.find(m => m.sampler?.temperature === 0.1)!;
const model = (change: Partial<Model> = {}) =>
  ({
    id: cool.id,
    origin: ModelOrigin.HF,
    filename: cool.hfFilename,
    size: cool.sizeBytes,
    hash: cool.sha256,
    ...change,
  }) as Model;

it('answers with the values of the maker where nobody chose another', () => {
  expect(withMakerSampling(defaultCompletionParams, model())).toEqual({
    ...defaultCompletionParams,
    temperature: 0.1,
    top_k: 50,
    penalty_repeat: 1.1,
  });
});

// Qwen3.5: the maker names temperature 1.0 only together with this penalty.
it('takes the presence penalty with the high temperature', () => {
  const warm = LIBRARY_CATALOG.find(m => m.sampler?.presence_penalty === 1.5)!;
  expect(
    makerValuesInUse(
      defaultCompletionParams,
      model({filename: warm.hfFilename, hash: warm.sha256}),
    ),
  ).toMatchObject({temperature: 1, min_p: 0, penalty_present: 1.5});
});

it('finds a file without a hash by its repository, name and size', () => {
  const file = {hash: undefined, hfModel: {id: cool.hfRepo} as any};
  expect(makerValuesInUse({} as any, model(file)).temperature).toBe(0.1);
  expect(
    makerValuesInUse({} as any, model({...file, hfModel: {id: 'a/b'} as any})),
  ).toEqual({});
});

it('keeps each value that differs from the app default', () => {
  const chosen = {...defaultCompletionParams, temperature: 0, top_k: 7};
  expect(withMakerSampling(chosen, model())).toEqual({
    ...chosen,
    penalty_repeat: 1.1,
  });
});

it('fills a value the saved settings do not have', () => {
  const saved = {...defaultCompletionParams, temperature: undefined};
  expect(withMakerSampling(saved, model()).temperature).toBe(0.1);
});

it('takes 0 as a value of the maker', () => {
  const sampler = {temperature: 0, min_p: 0, source: 'https://a.example'};
  expect(makerSamplers(sampler)).toEqual({temperature: 0, min_p: 0});
});

it('takes nothing from an entry marked default', () => {
  expect(
    makerSamplers({temperature: 0.2, top_k: 9, source: 'default'}),
  ).toEqual({});
  const marked = LIBRARY_CATALOG.find(m => m.sampler?.source === 'default')!;
  expect(
    withMakerSampling(
      defaultCompletionParams,
      model({filename: marked.hfFilename, hash: marked.sha256}),
    ),
  ).toEqual(defaultCompletionParams);
});

it.each([
  ['no model', undefined],
  ['a model outside the catalog', model({hash: 'f'.repeat(64)})],
  ['a model on a server', model({origin: ModelOrigin.REMOTE})],
  ['the same file, imported', model({origin: ModelOrigin.LOCAL})],
])('changes nothing for %s', (_name, other) => {
  expect(withMakerSampling(defaultCompletionParams, other)).toEqual(
    defaultCompletionParams,
  );
});

it('knows every sampler key of the catalog file, each with a number the app accepts', () => {
  const samplers = models.flatMap(m => (m.sampler ? [m.sampler] : []));
  expect(samplers.length).toBeGreaterThan(50);
  for (const sampler of samplers) {
    const {source, ...values} = sampler as ModelSampler;
    expect(source).toBeTruthy();
    for (const [name, value] of Object.entries(values)) {
      const param = MAKER_PARAMS[name as keyof typeof MAKER_PARAMS];
      expect([name, param]).toEqual([name, expect.any(String)]);
      expect([
        name,
        value,
        validateNumericField(
          value,
          COMPLETION_PARAMS_METADATA[param]!.validation,
        ).isValid,
      ]).toEqual([name, expect.any(Number), true]);
    }
  }
});
