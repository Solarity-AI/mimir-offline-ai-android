import LocalPal from '../LocalPal';
import {defaultCompletionParams} from '../../../utils/completionSettingsVersions';

/**
 * LocalPal is a WatermelonDB model, but its `pact` / `greeting` round-trip
 * logic is pure JSON-stringify/parse via getters. Under the jest mock for
 * watermelondb decorators (see __mocks__/external/@nozbe/watermelondb/
 * decorators.js) fields are just plain instance properties, so we can set
 * them directly and exercise toPal() / getters without a real DB.
 */
function makePal(raw: Record<string, any> = {}): LocalPal {
  // WatermelonDB decorators are no-ops in the jest mock, so a plain object
  // with LocalPal.prototype is enough to exercise the pure-JS round-trip.
  const base: Record<string, any> = {
    name: 'Test',
    systemPrompt: '',
    isSystemPromptChanged: false,
    useAIPrompt: false,
    source: 'local',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    ...raw,
  };
  const instance = Object.create(LocalPal.prototype);
  for (const [k, v] of Object.entries(base)) {
    Object.defineProperty(instance, k, {
      value: v,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
  return instance as LocalPal;
}

describe('LocalPal.toPal - pact / greeting round-trip', () => {
  it('serializes pact via safeStringify and parses via getter', () => {
    const pactData = {
      talents: [
        {name: 'render_html', necessity: 'required'},
        {name: 'calculate', necessity: 'optional'},
      ],
    };
    const stringified = LocalPal.safeStringify(pactData);
    expect(stringified).toBe(
      '{"talents":[{"name":"render_html","necessity":"required"},{"name":"calculate","necessity":"optional"}]}',
    );

    const pal = makePal({pact: stringified});
    expect(pal.pactObject).toEqual(pactData);
    const view = pal.toPal();
    expect(view.pact).toEqual(pactData);
  });

  it('serializes greeting via safeStringify and parses via getter', () => {
    const stringified = LocalPal.safeStringify({text: 'hi there'});
    expect(stringified).toBe('{"text":"hi there"}');

    const pal = makePal({greeting: stringified});
    expect(pal.greetingObject).toEqual({text: 'hi there'});
    expect(pal.toPal().greeting).toEqual({text: 'hi there'});
  });

  it('round-trips greeting.suggestedPrompts alongside text', () => {
    const full = {
      text: 'hi there',
      suggestedPrompts: ['Tell me a joke', 'Summarize this'],
    };
    const pal = makePal({greeting: LocalPal.safeStringify(full)});
    expect(pal.greetingObject).toEqual(full);
    expect(pal.toPal().greeting).toEqual(full);
  });

  it('returns undefined when pact/greeting are unset', () => {
    const pal = makePal({});
    expect(pal.pactObject).toBeUndefined();
    expect(pal.greetingObject).toBeUndefined();
    const view = pal.toPal();
    expect(view.pact).toBeUndefined();
    expect(view.greeting).toBeUndefined();
  });

  it('safeStringify returns undefined for null/undefined (preserves absence)', () => {
    expect(LocalPal.safeStringify(undefined)).toBeUndefined();
    expect(LocalPal.safeStringify(null)).toBeUndefined();
  });

  it('getters are defensive against malformed JSON', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const pal = makePal({
      defaultModel: '{bad',
      promptGenerationModel: '{bad',
      color: '{bad',
      capabilities: '{bad',
      parameters: '{bad',
      parameterSchema: '{bad',
      creatorInfo: '{bad',
      categories: '{bad',
      tags: '{bad',
      generationSettings: '{bad',
      pact: 'not json',
      greeting: '{bad',
    });

    expect(pal.defaultModelObject).toBeUndefined();
    expect(pal.promptGenerationModelObject).toBeUndefined();
    expect(pal.colorArray).toBeUndefined();
    expect(pal.capabilitiesObject).toEqual({});
    expect(pal.parametersObject).toEqual({});
    expect(pal.parameterSchemaArray).toEqual([]);
    expect(pal.creatorInfoObject).toBeUndefined();
    expect(pal.categoriesArray).toEqual([]);
    expect(pal.tagsArray).toEqual([]);
    expect(pal.generationSettingsObject).toBeUndefined();
    expect(pal.completionSettingsObject).toBeUndefined();
    expect(pal.pactObject).toBeUndefined();
    expect(pal.greetingObject).toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('parses valid JSON fields and merges partial completionSettings with defaults', () => {
    const pal = makePal({
      defaultModel: JSON.stringify({id: 'm1'}),
      promptGenerationModel: JSON.stringify({id: 'm2'}),
      color: JSON.stringify(['#111', '#222']),
      capabilities: JSON.stringify({video: true}),
      parameters: JSON.stringify({role: 'guide'}),
      parameterSchema: JSON.stringify([
        {key: 'role', type: 'text', label: 'Role', required: true},
      ]),
      creatorInfo: JSON.stringify({id: 'c1', name: 'Maker'}),
      categories: JSON.stringify(['helper']),
      tags: JSON.stringify(['local']),
      generationSettings: JSON.stringify({temperature: 0.42}),
    });

    expect(pal.defaultModelObject).toEqual({id: 'm1'});
    expect(pal.promptGenerationModelObject).toEqual({id: 'm2'});
    expect(pal.colorArray).toEqual(['#111', '#222']);
    expect(pal.capabilitiesObject).toEqual({video: true});
    expect(pal.parametersObject).toEqual({role: 'guide'});
    expect(pal.parameterSchemaArray).toHaveLength(1);
    expect(pal.creatorInfoObject).toEqual({id: 'c1', name: 'Maker'});
    expect(pal.categoriesArray).toEqual(['helper']);
    expect(pal.tagsArray).toEqual(['local']);
    expect(pal.generationSettingsObject).toEqual({temperature: 0.42});
    expect(pal.completionSettingsObject).toEqual({
      ...defaultCompletionParams,
      temperature: 0.42,
    });

    const nonObjectSettings = makePal({generationSettings: '"scalar"'});
    expect(nonObjectSettings.completionSettingsObject).toBeUndefined();

    const arraySettings = makePal({generationSettings: '["bad"]'});
    expect(arraySettings.completionSettingsObject).toBeUndefined();

    const unversionedLegacy = makePal({
      generationSettings: JSON.stringify({n_predict: 1024, temperature: 0.6}),
    });
    expect(unversionedLegacy.completionSettingsObject).toMatchObject({
      version: 4,
      n_predict: -1,
      temperature: 0.6,
    });

    const v3Legacy = makePal({
      generationSettings: JSON.stringify({version: 3, n_predict: 1024}),
    });
    expect(v3Legacy.completionSettingsObject).toMatchObject({
      version: 4,
      n_predict: -1,
    });

    const v4Custom = makePal({
      generationSettings: JSON.stringify({version: 4, n_predict: 1024}),
    });
    expect(v4Custom.completionSettingsObject).toMatchObject({
      version: 4,
      n_predict: 1024,
    });
  });

  it('safeStringifyArray always returns a string and both helpers guard circular objects', () => {
    expect(LocalPal.safeStringifyArray([])).toBe('[]');
    expect(LocalPal.safeStringifyArray(['a', 'b'])).toBe('["a","b"]');
    expect(LocalPal.safeStringifyArray(undefined as any)).toBe('[]');

    const circular: any = {};
    circular.self = circular;
    expect(LocalPal.safeStringify(circular)).toBe('{}');
    expect(LocalPal.safeStringifyArray([circular])).toBe('[]');
  });
});
