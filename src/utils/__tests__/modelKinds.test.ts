import {models, seats} from '../../../e2e/fixtures/verified-candidates.json';
import {
  APPROVED_TOTALS,
  badgesFor,
  kindClass,
  KIND_CLASSES,
  kindFieldProblems,
  kindsOf,
  seatGaps,
  spreadOf,
} from '../modelKinds';
import type {KindClass, ModelCategory, SeatEntry} from '../modelKinds';

const CATEGORIES = ['censored', 'uncensored'] as const;
const CARDS = ['small', 'medium', 'large'] as const;
const KINDS_IN: Record<KindClass, string[]> = {
  text: ['text'],
  image: ['text', 'image'],
  audio: ['text', 'audio'],
  omni: ['text', 'image', 'audio'],
};

const projector = {
  hfRepo: 'maker/model-GGUF',
  hfFilename: 'mmproj-model-f16.gguf',
  size: 1_000,
  sha256: 'a'.repeat(64),
  revision: 'b'.repeat(40),
};
const textEntry = {kindsIn: ['text'], kindsOut: ['text'], projector: null};
const imageEntry = {...textEntry, kindsIn: ['text', 'image'], projector};

const fullCatalog = (): SeatEntry[] =>
  CATEGORIES.flatMap(category =>
    CARDS.flatMap(tier =>
      KIND_CLASSES.flatMap(kind =>
        Array.from({length: seats[category][tier][kind]}, () => ({
          category,
          tier,
          kindsIn: KINDS_IN[kind],
        })),
      ),
    ),
  );

describe('seat map', () => {
  it.each(CATEGORIES.flatMap(c => CARDS.map(card => [c, card] as const)))(
    'gives the %s %s card 10 seats',
    (category, card) => {
      const row = seats[category][card];
      expect(Object.keys(row)).toEqual([...KIND_CLASSES]);
      expect(KIND_CLASSES.reduce((sum, kind) => sum + row[kind], 0)).toBe(10);
    },
  );

  it('adds up to the approved totals', () => {
    const total = (category: ModelCategory) =>
      KIND_CLASSES.map(kind =>
        CARDS.reduce((sum, card) => sum + seats[category][card][kind], 0),
      );
    expect(total('censored')).toEqual([14, 9, 2, 5]);
    expect(total('uncensored')).toEqual([19, 9, 0, 2]);
    expect(spreadOf(fullCatalog())).toEqual(APPROVED_TOTALS);
  });
});

describe('kinds', () => {
  it.each([
    [['text'], 'text'],
    [['text', 'image'], 'image'],
    [['text', 'image', 'video'], 'image'],
    [['text', 'audio'], 'audio'],
    [['text', 'image', 'audio', 'video'], 'omni'],
  ])('puts %j in the %s seats', (kindsIn, expected) => {
    expect(kindClass({kindsIn})).toBe(expected);
  });

  it('reads an entry without kind fields as text only', () => {
    expect(kindsOf({})).toEqual(['text']);
    expect(kindClass({})).toBe('text');
    expect(badgesFor({})).toEqual(['text']);
  });

  it('orders the badges Text, Image, Audio, Video, Thinking, Tools', () => {
    expect(
      badgesFor({
        kindsIn: ['video', 'audio', 'image', 'text'],
        thinking: 'always',
        tools: true,
      }),
    ).toEqual(['text', 'image', 'audio', 'video', 'thinking', 'tools']);
    expect(badgesFor({kindsIn: ['text'], thinking: 'switch'})).toEqual([
      'text',
      'thinking',
    ]);
    expect(
      badgesFor({kindsIn: ['text'], thinking: 'none', tools: false}),
    ).toEqual(['text']);
  });
});

describe('seatGaps', () => {
  it('is empty when every seat has a model', () => {
    expect(seatGaps(fullCatalog(), seats)).toEqual([]);
  });

  it('names the card, the kind and the number of open seats', () => {
    const omni = (entry: SeatEntry) =>
      entry.category === 'censored' &&
      entry.tier === 'large' &&
      kindClass(entry) === 'omni';
    const rest = fullCatalog().filter(entry => !omni(entry));
    expect(seatGaps(rest, seats)).toEqual([
      {category: 'censored', tier: 'large', kind: 'omni', open: 3},
    ]);
    // A model of another kind does not fill the seat.
    const text = {category: 'censored', tier: 'large', kindsIn: ['text']};
    expect(seatGaps([...rest, text], seats)).toHaveLength(1);
  });

  it('has no open image or omni seat for the listed uncensored models', () => {
    const listed = models
      .filter(m => m.category === 'uncensored' && m.star && !m.excluded)
      .map(m => ({...m, tier: m.sizeClass}));
    const gaps = seatGaps(listed, seats).filter(
      gap => gap.category === 'uncensored',
    );
    expect(gaps).toEqual([]);
    expect(spreadOf(listed).uncensored).toEqual(APPROVED_TOTALS.uncensored);
  });
});

describe('kindFieldProblems', () => {
  it('accepts valid entries', () => {
    expect(kindFieldProblems(textEntry)).toEqual([]);
    expect(
      kindFieldProblems({
        ...imageEntry,
        thinking: 'switch',
        tools: true,
        sampler: {
          temperature: 0.7,
          top_p: 0.8,
          top_k: 20,
          min_p: 0,
          repeat_penalty: 1.05,
          presence_penalty: 1.5,
          source: 'https://huggingface.co/maker/model',
        },
        revision: 'c'.repeat(40),
      }),
    ).toEqual([]);
    expect(
      kindFieldProblems({
        ...textEntry,
        sampler: {temperature: 0.7, source: 'default'},
      }),
    ).toEqual([]);
  });

  it.each([
    ['an unknown kind', {kindsIn: ['text', 'smell']}, 'kindsIn'],
    ['no text input', {kindsIn: ['image'], projector}, 'kindsIn'],
    ['a kind named twice', {kindsIn: ['text', 'text']}, 'kindsIn'],
    ['no input kinds', {kindsIn: undefined}, 'kindsIn'],
    ['speech out', {kindsOut: ['text', 'audio']}, 'kindsOut'],
    ['no output kinds', {kindsOut: undefined}, 'kindsOut'],
    [
      'image input without a projector',
      {kindsIn: ['text', 'image']},
      'projector',
    ],
    ['a projector on a text model', {projector}, 'projector'],
    ['a missing projector field', {projector: undefined}, 'projector'],
    ['an unknown thinking mode', {thinking: 'sometimes'}, 'thinking'],
    ['a short revision', {revision: 'main'}, 'revision'],
    [
      'a sampler without a temperature',
      {sampler: {source: 'default'}},
      'sampler.temperature',
    ],
    [
      'a sampler without a source',
      {sampler: {temperature: 0.7}},
      'sampler.source',
    ],
    [
      'a presence penalty above 2',
      {sampler: {temperature: 0.7, source: 'default', presence_penalty: 3}},
      'sampler.presence_penalty',
    ],
    [
      'an unknown sampler setting',
      {sampler: {temperature: 0.7, source: 'default', magic: 1}},
      'sampler.magic',
    ],
  ])('rejects %s', (_, change, problem) => {
    expect(kindFieldProblems({...textEntry, ...change})).toContain(problem);
  });

  it.each(['hfRepo', 'hfFilename', 'size', 'sha256', 'revision'] as const)(
    'rejects a projector without %s',
    field => {
      const incomplete = Object.fromEntries(
        Object.entries(projector).filter(([key]) => key !== field),
      );
      expect(kindFieldProblems({...imageEntry, projector: incomplete})).toEqual(
        [`projector.${field}`],
      );
    },
  );
});
