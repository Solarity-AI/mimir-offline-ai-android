const fs = require('fs');
const path = require('path');
const {TEST_DEVICES} = require('../s25/devices');

const text = fs
  .readFileSync(
    path.join(__dirname, '../../.github/workflows/device-gates.yml'),
    'utf8',
  )
  .replaceAll('\r\n', '\n');

/** The block of 1 key, up to the next key at the same depth. */
function block(source, key, depth) {
  const pad = ' '.repeat(depth);
  const lines = source.split('\n');
  const start = lines.indexOf(`${pad}${key}:`);
  expect(start).toBeGreaterThan(-1);
  const length = lines
    .slice(start + 1)
    .findIndex(line => line.startsWith(pad) && /^\S/.test(line.slice(depth)));
  return lines
    .slice(start, length < 0 ? undefined : start + 1 + length)
    .join('\n');
}

const jobs = text.slice(text.indexOf('\njobs:\n'));
const catalog = block(jobs, 'catalog', 2);
const gates = block(jobs, 'gates', 2);
const options = key =>
  [...block(text, key, 6).matchAll(/^ {10}- (\S+)$/gm)].map(m => m[1]);

describe('device-gates.yml', () => {
  it('starts only by hand', () => {
    expect(block(text, 'on', 0).match(/^ {2}\w+:/gm)).toEqual([
      '  workflow_dispatch:',
    ]);
    expect(options('suite')).toEqual(['gates', 'catalog']);
  });

  it('runs the catalog check only in this repository and on its own runner', () => {
    expect(catalog).toContain(
      "if: github.repository == 'Solarity-AI/mimir-offline-ai-android' && inputs.suite == 'catalog'\n",
    );
    expect(catalog).toContain('runs-on: [self-hosted, test-devices]\n');
    expect(text.match(/runs-on: .*test-devices/g)).toHaveLength(1);
  });

  it('offers exactly the 3 test devices', () => {
    expect(options('device')).toEqual(TEST_DEVICES.map(d => d.slug));
    expect(options('category')).toEqual(['all', 'censored', 'uncensored']);
    expect(options('class')).toEqual(['all', 'small', 'medium', 'large']);
  });

  it('never runs 2 checks on 1 device at the same time', () => {
    expect(block(text, 'concurrency', 0)).toContain(
      "group: ${{ inputs.suite == 'catalog' && format('catalog-check-{0}', inputs.device) || 'device-gates-s25' }}\n  cancel-in-progress: false",
    );
  });

  it('takes the serial from the runner and names no device address or host', () => {
    // The names of the runner's own variables, picked by the chosen device.
    for (const {slug} of TEST_DEVICES) {
      const name = `ANDROID_SERIAL_${slug.replaceAll('-', '_').toUpperCase()}`;
      expect(catalog).toContain(`${slug}) serial="\${${name}:-}" ;;\n`);
    }
    expect(catalog).toContain('echo "::add-mask::$serial"');
    // Nothing but the runner sets them: not an input, not an env block.
    expect(text).not.toMatch(/^\s+ANDROID_SERIAL\w*:/m);
    expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b|:\d{4,5}\b|\.local\b/);
    expect(text).not.toMatch(/--device (?!"\$serial")/);
    expect(text).not.toMatch(/\$\{\{[^}]*\bsecrets\b/);
  });

  it('uploads only the records, 1 artifact per device', () => {
    expect(catalog).toContain('name: catalog-check-${{ inputs.device }}\n');
    expect(catalog).toContain('path: ${{ runner.temp }}/catalog-check\n');
  });

  it('puts no input straight into a shell script', () => {
    for (const script of text.split(/\n\s+run: \|\n/).slice(1)) {
      expect(script.split(/\n {6}- /)[0]).not.toContain('${{ inputs.');
    }
  });

  it('keeps the S25 gates apart from the catalog check', () => {
    expect(gates).toContain(
      "if: github.repository == 'Solarity-AI/mimir-offline-ai-android' && inputs.suite == 'gates'\n",
    );
    expect(gates).toContain('runs-on: [self-hosted, s25-host]\n');
    expect(gates.match(/bash scripts\/s25\/run-gates\.sh .*/g)).toEqual([
      'bash scripts/s25/run-gates.sh --gates "$GATES" --backends "$BACKENDS" --out "$REPORT_DIR"',
      'bash scripts/s25/run-gates.sh --gates "$GATES" --backends "$BACKENDS" --out "$REPORT_DIR" --apk "$apk"',
    ]);
    expect(gates).toContain('name: s25-gate-report\n');
    expect(gates).not.toMatch(/inputs\.(device|category|class|models)\b/);
  });
});
