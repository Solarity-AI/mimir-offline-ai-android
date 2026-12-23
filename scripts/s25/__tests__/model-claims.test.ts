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

it('says "Tested on" only with the device, the date and the speed of a record', () => {
  const {line} = JSON.parse(read('src/locales/en.json')).models.tested;
  for (const fact of ['{{device}}', '{{date}}', '{{speed}}']) {
    expect(line).toContain(fact);
  }
  // The app shows these records as they are: 1 per device, with the name a
  // person knows ("Pixel 10") and not the short name of a report ("pixel-10").
  const {models} = JSON.parse(read('e2e/fixtures/verified-candidates.json'));
  for (const {testedOn = []} of models) {
    const devices = testedOn.map((record: {device: string}) => record.device);
    expect(new Set(devices).size).toBe(devices.length);
    for (const {device, date, tokensPerSecond} of testedOn) {
      expect(device).toMatch(/^[A-Z]/);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(tokensPerSecond).toBeGreaterThan(0);
    }
  }
});
