import {models} from '../../../../e2e/fixtures/verified-candidates.json';
import type {ModelCategory, ModelKind} from '../../../utils/modelKinds';
import {
  matchesKinds,
  orderedSections,
  readKinds,
  toggleKind,
} from '../modelSections';

it('keeps 3 size groups inside each category and sorts each group by loaded, fit, bytes and name', () => {
  const files = [
    {name: 'Zulu', bytes: 1004},
    {name: 'Alpha', bytes: 1004},
    {name: 'Beta', bytes: 1003},
    {name: 'Oversized', bytes: 500, tooLarge: true},
    {name: 'Loaded', bytes: 1500, loaded: true},
  ].map(row => ({
    ...row,
    category: 'uncensored' as const,
    tier: 'small' as const,
  }));
  const groups = orderedSections(files);
  expect(groups.map(group => group.category)).toEqual([
    'uncensored',
    'censored',
  ]);
  for (const group of groups) {
    expect(group.sections.map(size => size.tier)).toEqual([
      'small',
      'medium',
      'large',
    ]);
  }
  expect(groups[0].sections[0].rows.map(row => row.name)).toEqual([
    'Loaded',
    'Beta',
    'Alpha',
    'Zulu',
    'Oversized',
  ]);
  expect(groups[1].sections[0].rows).toHaveLength(0);
});

it('places each pinned file in exactly 1 of the 6 groups', () => {
  const picks = models
    .filter(file => file.star)
    .map(file => ({
      category: file.category as ModelCategory,
      tier: file.sizeClass,
      name: file.filename,
      bytes: file.size,
    }));
  const groups = orderedSections(picks);
  expect(
    groups.flatMap(group => group.sections.map(size => size.rows.length)),
  ).toEqual([10, 10, 10, 1, 1, 1]);
  expect(
    new Set(groups.flatMap(group => group.sections.flatMap(size => size.rows)))
      .size,
  ).toBe(picks.length);
});

const samples: Record<string, ModelKind[]> = {
  text: ['text'],
  image: ['text', 'image'],
  audio: ['text', 'audio'],
  omni: ['text', 'image', 'audio'],
  all: ['text', 'image', 'audio', 'video'],
};

it.each<[ModelKind[], string[]]>([
  [[], ['text', 'image', 'audio', 'omni', 'all']],
  [['text'], ['text']],
  [['image'], ['image', 'omni', 'all']],
  [['audio'], ['audio', 'omni', 'all']],
  [
    ['image', 'audio'],
    ['omni', 'all'],
  ],
  [['image', 'audio', 'video'], ['all']],
])('keeps only the models that match the filter %j', (chosen, expected) => {
  expect(
    Object.keys(samples).filter(name => matchesKinds(samples[name], chosen)),
  ).toEqual(expected);
});

it.each<[ModelKind[], ModelKind, ModelKind[]]>([
  [[], 'image', ['image']],
  [['image'], 'image', []],
  [['audio'], 'image', ['image', 'audio']],
  [['image', 'audio'], 'text', ['text']],
  [['text'], 'video', ['video']],
  [['text'], 'text', []],
])('turns the filter %j into the right one after a tap on %s', (...args) => {
  const [chosen, kind, expected] = args;
  expect(toggleKind(chosen, kind)).toEqual(expected);
});

it.each<[unknown, ModelKind[]]>([
  [undefined, []],
  ['', []],
  ['image', ['image']],
  ['audio,image', ['image', 'audio']],
  [
    ['image', 'audio'],
    ['image', 'audio'],
  ],
  ['image,smell', ['image']],
  ['text,image', ['image']],
  [7, []],
])('reads the page parameter %j', (param, expected) => {
  expect(readKinds(param)).toEqual(expected);
});
