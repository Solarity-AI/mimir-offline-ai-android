import {excerptAround, searchTerm} from '../excerpt';

const find = (text: string, words: string) =>
  excerptAround(text, searchTerm(words));

it('gives the text on 1 line, and nothing without a match', () => {
  expect(find('Plant\n\nferns  here', ' Plant Ferns ')).toBe(
    'Plant ferns here',
  );
  expect(find('Plant ferns', 'moss')).toBeUndefined();
});

it('ignores case and accents', () => {
  expect(find('Résumé für İstanbul', 'resume fur istanbul')).toBe(
    'Résumé für İstanbul',
  );
});

it('starts at a whole word shortly before a match far into the text', () => {
  const text = `${'word '.repeat(100)}then the ferns grow ${'more '.repeat(100)}`;
  const excerpt = find(text, 'ferns')!;
  expect(excerpt).toMatch(/^…word .*then the ferns grow more/);
  expect(excerpt.length).toBeLessThanOrEqual(141);
});

it('finds the place after characters that get longer when folded', () => {
  expect(find(`${'ﬁ'.repeat(200)} ferns`, 'ferns')).toBe('…ferns');
});

it('never splits an emoji', () => {
  expect(find(`${'🌊'.repeat(40)}ferns${'🌊'.repeat(90)}`, 'ferns')).toBe(
    `…ferns${'🌊'.repeat(67)}`,
  );
});
