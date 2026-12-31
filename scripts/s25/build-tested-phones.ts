/** Generate the public list of tested phones from the checked-in run records. */
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';
import {passes} from '../../src/utils/longAnswerProof.ts';
import {RECORD_DEVICES} from './build-verified-list.ts';

const PAGE = 'docs/tested-phones.md';

// 1 folder of records per check, with 1 folder per device in it.
const CHECKS = [
  {
    folder: 'e2e/baselines/verified',
    name: 'Long answers',
    // Count the answers again: an edited pass flag is no result.
    passed: (r: any) =>
      r.pass === true &&
      r.newExits === 0 &&
      r.runs?.length === 3 &&
      r.runs.every(passes),
  },
  {
    folder: 'e2e/baselines/catalog',
    name: 'Catalog check',
    // catalog-evidence checked each record before it copied it here.
    passed: (r: any) => r.pass === true,
  },
];

/** The records in a folder, or none when the folder does not exist. */
export type ReadRecords = (folder: string) => any[];

const readRecords: ReadRecords = folder =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter(file => file.endsWith('.json'))
        .sort()
        .map(file => JSON.parse(readFileSync(join(folder, file), 'utf8')))
    : [];

export function testedPhones(read: ReadRecords = readRecords) {
  const rows: string[] = [];
  const untested: string[] = [];
  for (const {slug, kind, name} of RECORD_DEVICES) {
    const before = rows.length;
    for (const check of CHECKS) {
      const records = read(join(check.folder, slug));
      for (const {id, device} of records) {
        if (device?.slug !== slug || device.kind !== kind) {
          throw new Error(`Record ${id} in ${slug} is of another device`);
        }
      }
      // A device below a card's memory mark loads nothing, so it ran nothing.
      const ran = records.filter(r => !r.skip);
      if (!ran.length) {
        continue;
      }
      const memory = Math.min(...ran.map(r => r.device.ramBytes)) / 1e9;
      const versions = [...new Set(ran.map(r => r.app.version))].sort((a, b) =>
        a.localeCompare(b, 'en', {numeric: true}),
      );
      const last = ran
        .map(r => r.date)
        .sort()
        .at(-1);
      const cells = [
        name,
        `${memory.toFixed(1)} GB`,
        check.name,
        versions.join(', '),
        last,
        ran.length,
        ran.filter(check.passed).length,
      ];
      rows.push(`| ${cells.join(' | ')} |`);
    }
    if (rows.length === before) {
      untested.push(name);
    }
  }
  const table = rows.length
    ? `| Device | Memory | Check | Mimir test build | Last run | Model files tried | Passed |
|---|---|---|---|---|---:|---:|
${rows.join('\n')}`
    : 'No device has a published run.';
  const missing = untested.length
    ? `\nNo published run yet: ${untested.join(', ')}.\n`
    : '';
  return `# Tested phones

The phones and tablets on which a test build of Mimir ran models, from the run records in this repository. A device that is not listed was not tested. That does not mean Mimir fails there.

${table}
${missing}
- **Memory** is what Android reports, which is less than the size on the box.
- **Long answers** asks 3 questions per model file. A file passes when each answer has at least 5,000 visible characters and 60% distinct 5-word sequences, and the app stays running.
- **Catalog check** asks 1 short question for each kind of input a model takes.
- **Passed** counts this phone check only. [Model verification results](verified-models.md) also need desktop checks of the same file, so they can list fewer files.

The records do not hold the Android version. How the checks work: [device gates](device-gates.md).
`;
}

if (process.argv[1]?.endsWith('build-tested-phones.ts')) {
  const page = testedPhones();
  if (!process.argv.includes('--check')) {
    writeFileSync(PAGE, page);
  } else if (readFileSync(PAGE, 'utf8') !== page) {
    throw new Error('Stale ' + PAGE);
  }
}
