import {readFileSync} from 'fs';
import {testedPhones} from '../build-tested-phones';

const read = (file: string) => readFileSync(file, 'utf8');
const answer = {chars: 5000, unique5: 0.6, killed: false, stop: 'model_end'};
const record = (patch: object = {}) => ({
  id: 'small-01',
  date: '2026-12-01',
  device: {kind: 'phone', slug: 'pixel-10', ramBytes: 11652833280},
  app: {version: '0.1.9'},
  pass: true,
  newExits: 0,
  runs: [answer, answer, answer],
  ...patch,
});
const LONG = 'e2e/baselines/verified/pixel-10';
const CATALOG = 'e2e/baselines/catalog/pixel-10';
const page = (files: Record<string, unknown[]>) =>
  testedPhones(folder => files[folder] ?? []);
const rows = (text: string) =>
  text.split('\n').filter(line => /^\| (?!Device )/.test(line));

it('keeps the published phone list in sync with the run records (#674)', () => {
  expect(read('docs/tested-phones.md')).toBe(testedPhones());
  expect(rows(testedPhones()).join()).toContain('Galaxy S25 Ultra');
});

it('links the phone list where the page says what is proven', () => {
  const claim = read('docs/what-is-proven.md')
    .split('\n')
    .find(line => line.includes('every arm64 phone with Android 7'));
  expect(claim).toContain('](tested-phones.md)');
  expect(claim).toContain('| not proven |');
  expect(read('README.md')).toContain('](docs/tested-phones.md)');
});

it('sums up the runs of a device: versions, last day, tried and passed', () => {
  const text = page({
    [LONG]: [
      record({date: '2026-12-03', app: {version: '0.1.10'}}),
      record({pass: false}),
    ],
  });
  expect(rows(text)).toEqual([
    '| Pixel 10 | 11.7 GB | Long answers | 0.1.9, 0.1.10 | 2026-12-03 | 2 | 1 |',
  ]);
  expect(text).toContain(
    'No published run yet: Galaxy A15, Samsung tablet SM-X940, Galaxy S25 Ultra.',
  );
});

it.each([
  ['a new process exit', {newExits: 1}],
  ['a missing answer', {runs: [answer, answer]}],
  ['a short answer', {runs: [answer, answer, {...answer, chars: 4999}]}],
  ['a load error', {runs: undefined, stop: 'error'}],
])('counts %s as tried, not as passed, whatever its flag says', (_, patch) => {
  expect(rows(page({[LONG]: [record(patch)]}))[0]).toMatch(/\| 1 \| 0 \|$/);
});

it('lists catalog runs on their own row, without the skipped models', () => {
  const skipped = record({skip: 'below-band', pass: undefined});
  expect(rows(page({[CATALOG]: [record(), skipped]}))).toEqual([
    '| Pixel 10 | 11.7 GB | Catalog check | 0.1.9 | 2026-12-01 | 1 | 1 |',
  ]);
  const text = page({[CATALOG]: [skipped]});
  expect(rows(text)).toEqual([]);
  expect(text).toContain('No device has a published run.');
});

it('refuses a record that lies in the folder of another device', () => {
  const other = {kind: 'phone', slug: 'galaxy-a15', ramBytes: 6e9};
  expect(() => page({[LONG]: [record({device: other})]})).toThrow(
    'Record small-01 in pixel-10 is of another device',
  );
});
