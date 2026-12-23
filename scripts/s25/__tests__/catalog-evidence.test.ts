import {createHash} from 'crypto';
import fs from 'fs';
import path from 'path';
import {isDeepStrictEqual} from 'util';
import {floors, text} from '../../../e2e/fixtures/catalog-check.json';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {kindsOf} from '../../../src/utils/modelKinds';
import type {TestedOn} from '../../../src/utils/modelKinds';
import {runsCard} from '../devices';

// The records that catalog-evidence keeps from the runs on the test devices:
// <device>/<model id>.json.
const RECORDS = path.join(__dirname, '../../../e2e/baselines/catalog');
const DEVICES = [
  ['pixel-10', 'Pixel 10'],
  ['galaxy-a15', 'Galaxy A15'],
  ['galaxy-tab-sm-x940', 'Samsung tablet SM-X940'],
] as const;
const PINS = [
  'id',
  'hfModelId',
  'filename',
  'size',
  'sha256',
  'projector',
] as const;

type Entry = Pick<(typeof models)[number], (typeof PINS)[number]> & {
  sizeClass: string;
  kindsIn: string[];
  star?: boolean;
  testedOn?: TestedOn[];
};
type Records = Partial<Record<(typeof DEVICES)[number][0], any>>;

const checksum = (record: object) =>
  createHash('sha256').update(JSON.stringify(record)).digest('hex');
const cardOf = (entry: Entry) => entry.sizeClass as keyof typeof floors;

// Read again from the counters: a `pass` in the file is not enough.
function passed(entry: Entry, record: any): boolean {
  const {pass, outcome, newExits, replies} = record;
  return (
    pass === true &&
    outcome === 'complete' &&
    newExits?.length === 0 &&
    kindsOf(entry).every(kind => {
      const reply = replies?.find((r: any) => r.kind === kind);
      return kind === 'text'
        ? reply?.chars >= text.minChars &&
            reply.tokensPerSecond >= floors[cardOf(entry)]
        : reply?.hit === true;
    })
  );
}

/** What speaks against listing the model. Empty when its records hold. */
function problems(entry: Entry, records: Records): string[] {
  const found: string[] = [];
  const passes: TestedOn[] = [];
  for (const [slug, device] of DEVICES) {
    const {checksum: sum, ...record} = records[slug] ?? {};
    if (!records[slug]) {
      found.push(`${slug}: no record`);
    } else if (sum !== checksum(record)) {
      found.push(`${slug}: edited`);
    } else if (
      record.device?.slug !== slug ||
      PINS.some(pin => !isDeepStrictEqual(record[pin], entry[pin]))
    ) {
      found.push(`${slug}: another file or device`);
    } else if (record.skip === 'below-band') {
      if (runsCard(record.device.ramBytes, cardOf(entry))) {
        found.push(`${slug}: skipped a card it can hold`);
      }
    } else if (!passed(entry, record)) {
      found.push(`${slug}: failed`);
    } else {
      const {tokensPerSecond} = record.replies.find(
        (r: any) => r.kind === 'text',
      );
      passes.push({device, date: record.date, tokensPerSecond});
    }
  }
  if (!passes.length) {
    found.push('no pass');
  }
  if (!isDeepStrictEqual(entry.testedOn ?? [], passes)) {
    found.push('testedOn');
  }
  return found;
}

function recordsOf({id}: Entry): Records {
  const records: Records = {};
  for (const [slug] of DEVICES) {
    const file = path.join(RECORDS, slug, id + '.json');
    if (fs.existsSync(file)) {
      records[slug] = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  }
  return records;
}

/** Each problem of the catalog file, by model. */
function catalogProblems(entries: Entry[], read: (entry: Entry) => Records) {
  const all = entries.map(entry => ({entry, records: read(entry)}));
  // Before the 1st run on the test devices there is nothing to compare.
  if (!all.some(m => m.entry.testedOn || Object.keys(m.records).length)) {
    return [];
  }
  return all.flatMap(({entry, records}) =>
    problems(entry, records)
      // A model that is not listed may fail, but its records stay unchanged.
      .filter(p => entry.star || entry.testedOn || /edited|another/.test(p))
      .map(p => `${entry.id} ${p}`),
  );
}

it('lists only models whose records from the 3 test devices hold', () => {
  expect(catalogProblems(models, recordsOf)).toEqual([]);
});

describe('the rules, with sample records', () => {
  const GIB = 1024 ** 3;
  const date = '2026-12-23';
  const pins = {
    id: 'medium-98',
    hfModelId: 'maker/model-GGUF',
    filename: 'model-Q4_K_M.gguf',
    size: 3_000_000_000,
    sha256: 'a'.repeat(64),
    projector: {
      hfRepo: 'maker/model-GGUF',
      hfFilename: 'mmproj-model-Q8_0.gguf',
      size: 600_000_000,
      sha256: 'b'.repeat(64),
      revision: 'c'.repeat(40),
    },
  };
  const entry: Entry = {
    ...pins,
    sizeClass: 'medium',
    kindsIn: ['text', 'image', 'audio'],
    star: true,
    testedOn: [
      {device: 'Pixel 10', date, tokensPerSecond: 5},
      {device: 'Samsung tablet SM-X940', date, tokensPerSecond: 5},
    ],
  };
  const answer = {kind: 'text', chars: 900, tokensPerSecond: 5};
  const image = {kind: 'image', hit: true};
  const audio = {kind: 'audio', hit: true};
  const seal = (record: object) => ({...record, checksum: checksum(record)});
  const run = (slug: string, change: object = {}) =>
    seal({
      ...pins,
      device: {slug, ramBytes: 11 * GIB},
      date,
      outcome: 'complete',
      replies: [answer, image, audio],
      newExits: [],
      pass: true,
      ...change,
    });
  const below = (slug: string, ramBytes = 5.5 * GIB) =>
    seal({...pins, device: {slug, ramBytes}, date, skip: 'below-band'});
  const good: Records = {
    'pixel-10': run('pixel-10'),
    'galaxy-a15': below('galaxy-a15'),
    'galaxy-tab-sm-x940': run('galaxy-tab-sm-x940'),
  };

  it('accepts 2 passes and 1 device below the mark of the card', () => {
    expect(problems(entry, good)).toEqual([]);
    expect(catalogProblems([entry], () => good)).toEqual([]);
  });

  it.each<[string, any, string]>([
    ['a missing record', undefined, 'no record'],
    ['an edited record', {...good['pixel-10'], date: '2026-12-24'}, 'edited'],
    [
      'a record of another chat file',
      run('pixel-10', {sha256: 'd'.repeat(64)}),
      'another file or device',
    ],
    [
      'a record of another projector',
      run('pixel-10', {projector: {...pins.projector, size: 1}}),
      'another file or device',
    ],
    [
      'the record of another device',
      run('galaxy-tab-sm-x940'),
      'another file or device',
    ],
    ['a failed record', run('pixel-10', {pass: false}), 'failed'],
    [
      'a pass with a picture that was not read',
      run('pixel-10', {replies: [answer, {...image, hit: false}, audio]}),
      'failed',
    ],
    [
      'a pass without the sound answer',
      run('pixel-10', {replies: [answer, image]}),
      'failed',
    ],
    [
      'a pass below the speed floor',
      run('pixel-10', {
        replies: [{...answer, tokensPerSecond: 2.9}, image, audio],
      }),
      'failed',
    ],
    [
      'a pass with a new process exit',
      run('pixel-10', {newExits: ['low memory']}),
      'failed',
    ],
    [
      'a device that skipped a card it can hold',
      below('pixel-10', 11 * GIB),
      'skipped a card it can hold',
    ],
  ])('refuses %s', (_, record, problem) => {
    const records = {...good, 'pixel-10': record};
    expect(problems(entry, records)).toContain(`pixel-10: ${problem}`);
  });

  it('refuses a model that no device ran', () => {
    const records = Object.fromEntries(
      DEVICES.map(([slug]) => [slug, below(slug)]),
    );
    expect(problems({...entry, testedOn: undefined}, records)).toEqual([
      'no pass',
    ]);
  });

  it('refuses a testedOn that the records do not say', () => {
    const [phone, tablet] = entry.testedOn!;
    const faster = [{...phone, tokensPerSecond: 9}, tablet];
    expect(problems({...entry, testedOn: faster}, good)).toEqual(['testedOn']);
  });

  it('asks every listed model for records once 1 model has them', () => {
    const second = {...entry, id: 'medium-99', testedOn: undefined};
    const read = ({id}: Entry) => (id === entry.id ? good : {});
    expect(catalogProblems([entry, second], () => ({}))).not.toEqual([]);
    expect(catalogProblems([entry, second], read)).toEqual([
      'medium-99 pixel-10: no record',
      'medium-99 galaxy-a15: no record',
      'medium-99 galaxy-tab-sm-x940: no record',
      'medium-99 no pass',
    ]);
    // A reserve that is not listed may have no records.
    const reserve = {...second, star: false};
    expect(catalogProblems([entry, reserve], read)).toEqual([]);
    expect(catalogProblems([second, reserve], () => ({}))).toEqual([]);
  });
});
