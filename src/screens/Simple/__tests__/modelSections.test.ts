import {models} from '../../../../e2e/fixtures/verified-candidates.json';
import type {ModelCategory} from '../../../utils/modelKinds';
import {orderedSections} from '../modelSections';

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
