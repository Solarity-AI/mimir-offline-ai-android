import {readFileSync} from 'fs';
import {resolve} from 'path';

const read = (file: string) =>
  readFileSync(resolve(__dirname, '../../..', file), 'utf8');

it.each(['README.md', 'src/locales/en.json'])(
  'avoids unconditional model claims in %s',
  file => {
    expect(read(file)).not.toMatch(
      /never says no|knows everything|answers any question|always answers/i,
    );
  },
);

it('links the current report instead of promising a single download', () => {
  const guide = read('README.md');
  expect(guide).toContain('](docs/verified-models.md)');
  expect(guide).not.toContain('Gemma 3 1B (806 MB)');
});
