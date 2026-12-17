import {models} from '../../../../e2e/fixtures/verified-candidates.json';
import en from '../../../locales/en.json';
import {candidateDetails} from '../../../utils/modelDescriptions';
import {orderedSections} from '../modelSections';

it('keeps the loaded model first and sorts all 4 sections by fit, exact bytes and name', () => {
  const files = ['large', 'medium', 'small', 'phone'].flatMap(tier =>
    [
      {name: 'Zulu', bytes: 1004},
      {name: 'Alpha', bytes: 1004},
      {name: 'Beta', bytes: 1003},
      {name: 'Oversized', bytes: 500, tooLarge: true},
    ].map(row => ({tier, ...row})),
  );
  const groups = orderedSections([
    ...files,
    {tier: 'phone', name: 'Loaded', bytes: 1500, loaded: true},
  ]);
  expect(groups.map(group => group.tier)).toEqual([
    'phone',
    'small',
    'medium',
    'large',
  ]);
  expect(groups.map(group => group.rows.length)).toEqual([5, 4, 4, 4]);
  for (const group of groups) {
    expect(group.rows.map(row => row.name)).toEqual([
      ...(group.tier === 'phone' ? ['Loaded'] : []),
      'Beta',
      'Alpha',
      'Zulu',
      'Oversized',
    ]);
  }
});

it('sorts the 30 pinned example rows without publishing them as verified', () => {
  const picks = models
    .filter(file => file.star)
    .map(file => ({
      tier: file.sizeClass,
      name: candidateDetails(file.sha256, en.models.descriptions)!.displayName,
      bytes: file.size,
    }));
  const sections = orderedSections(picks);
  expect(sections.map(group => group.rows.length)).toEqual([0, 10, 10, 10]);
  for (const {rows} of sections) {
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].bytes).toBeGreaterThanOrEqual(rows[i - 1].bytes);
    }
  }
});
