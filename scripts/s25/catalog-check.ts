/** Catalog checks in the isolated Android test app, and the records they leave. */
import {createHash, randomUUID} from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {KIND_CLASSES, kindClass, kindsOf} from '../../src/utils/modelKinds.ts';
import type {
  ModelCategory,
  ModelKind,
  ProjectorFile,
  SeatMap,
  TestedOn,
} from '../../src/utils/modelKinds.ts';
import {runsCard, TEST_DEVICES} from './devices.ts';
import type {Device} from './devices.ts';
import {
  appVersion,
  atomic,
  checkout,
  classes,
  connect,
  folder,
  loadOf,
  observe,
  Offline,
  positive,
  ready,
  requireIdle,
  today,
  withReconnect,
} from './verify-models.ts';
import type {Candidate} from './verify-models.ts';

const categories = ['censored', 'uncensored'] as const;

export type Entry = Candidate & {
  category: ModelCategory;
  kindsIn: string[];
  projector: ProjectorFile | null;
  thinking?: string;
  testedOn?: TestedOn[];
};
type Catalog = {seats: SeatMap; models: Entry[]};

/** catalog-check.json: the floors, the questions and the media files. */
export type Rules = {
  floors: Record<Candidate['sizeClass'], number>;
  text: {minChars: number};
  media?: {[kind in ModelKind]?: {file: string; size: number; sha256: string}};
};

type Reply = {
  kind: string;
  chars: number;
  tokensPerSecond: number | null;
  seconds: number;
  promptTokens: number;
  thinkingTokens: number;
  tokenLimit?: number;
  stop: string;
  /** Null when the computer read no memory during this reply. */
  peakRssMb: number | null;
  hit?: boolean;
};
type Run = {
  outcome: string;
  load: ReturnType<typeof loadOf> | null;
  replies: Reply[];
  newExits: string[];
};
type About = {
  device: Device;
  app: {version: string; commit: string; flavor: string};
  engine: string;
  date: string;
};
export type CatalogRecord = About &
  Pick<Entry, 'id' | 'hfModelId' | 'filename' | 'size' | 'sha256'> &
  Partial<Run> & {
    projector: ProjectorFile | null;
    skip?: string;
    pass?: boolean;
    checksum?: string;
  };

// The run says something about the model only when it ends in 1 of these ways.
const OUTCOMES = ['complete', 'error:load', 'error:answer', 'killed'];
const STOPS = ['limit', 'model_end', 'stalled', 'error'];
// Every other end says nothing about the model: the step the app stopped at.
const BLOCKED = new Map([
  ['error:config', 'the test app comes from another commit than this checkout'],
  ['error:media', 'a picture, sound or clip did not arrive unchanged'],
  ['error:download', 'a download stopped or brought another file'],
  ['error:cleanup', 'the app could not remove its files'],
]);
const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;

/** The pass rules a run breaks, in words. An empty list is a pass. */
export function problems(
  entry: Pick<Entry, 'sizeClass' | 'kindsIn' | 'thinking'>,
  rules: Rules,
  {outcome, load, replies, newExits}: Run,
): string[] {
  const found: string[] = [];
  if (outcome !== 'complete') {
    found.push(outcome);
  }
  if (!load) {
    found.push('the model did not load');
  }
  for (const reason of newExits) {
    found.push('process exit: ' + reason);
  }
  const floor = rules.floors[entry.sizeClass];
  for (const kind of kindsOf(entry)) {
    const reply = replies.find(r => r.kind === kind);
    if (!reply) {
      found.push(`no ${kind} reply`);
    } else if (kind !== 'text') {
      if (reply.hit !== true) {
        found.push(`the ${kind} reply lacks the expected word`);
      }
    } else {
      if (reply.chars < rules.text.minChars) {
        found.push(`${reply.chars} of ${rules.text.minChars} characters`);
      }
      if (!(Number(reply.tokensPerSecond) >= floor)) {
        found.push(
          `${reply.tokensPerSecond} tokens per second, the floor is ${floor}`,
        );
      }
    }
  }
  if (entry.thinking === 'none' && replies.some(r => r.thinkingTokens > 0)) {
    found.push('thinking tokens from a model that does not think');
  }
  if (entry.thinking === 'always' && replies.some(r => !r.thinkingTokens)) {
    found.push('no thinking tokens from a model that always thinks');
  }
  return found;
}

// Treat everything from the device as untrusted: only known counts go on.
function repliesOf(entry: Entry, rows: unknown): Reply[] {
  const kinds = kindsOf(entry);
  if (!Array.isArray(rows) || rows.length > kinds.length) {
    throw new Error('Unexpected reply count');
  }
  return rows.map((row, i) => {
    const {kind, chars, tokensPerSecond, seconds, peakRssMb, hit} = row;
    const {promptTokens, thinkingTokens, tokenLimit, stop} = row;
    if (
      kind !== kinds[i] ||
      !count(chars) ||
      !positive(seconds) ||
      !count(promptTokens) ||
      !count(thinkingTokens) ||
      (tokenLimit !== undefined && !count(tokenLimit)) ||
      !STOPS.includes(stop) ||
      typeof hit !== (kind === 'text' ? 'undefined' : 'boolean')
    ) {
      throw new Error('Invalid or missing reply measurements');
    }
    return {
      kind,
      chars,
      // 1 word can be too short to time.
      tokensPerSecond: positive(tokensPerSecond) ? tokensPerSecond : null,
      seconds,
      promptTokens,
      thinkingTokens,
      tokenLimit,
      stop,
      peakRssMb: positive(peakRssMb) ? peakRssMb : null,
      hit,
    };
  });
}

/**
 * 1 record: the pins of the catalog file, the device, the app and what was
 * measured. Without a run it says that the device is below the card's mark.
 */
export function recordOf(
  entry: Entry,
  rules: Rules,
  {device, app, engine, date}: About,
  run?: {[key in keyof Run]?: any},
): CatalogRecord {
  const {id, hfModelId, filename, size, sha256, projector} = entry;
  const {slug, kind, ramBytes} = device;
  const {version, commit, flavor} = app;
  const about = {
    ...{id, hfModelId, filename, size, sha256, projector},
    device: {slug, kind, ramBytes},
    app: {version, commit, flavor},
    engine,
    date,
  };
  if (!run) {
    return {...about, skip: 'below-band'};
  }
  const {outcome, load, replies, newExits} = run;
  const measured = {
    outcome,
    load: load ? loadOf(load) : null,
    replies: repliesOf(entry, replies ?? []),
    newExits,
  };
  if (!OUTCOMES.includes(outcome)) {
    throw new Error('Unknown outcome');
  }
  return {
    ...about,
    ...measured,
    pass: !problems(entry, rules, measured).length,
  };
}

/** Finds an edit by hand. It is no proof against someone who wants to cheat. */
export const checksum = (record: object) =>
  createHash('sha256').update(JSON.stringify(record)).digest('hex');

const VERSION = /^\d[\da-z.-]{0,59}$/i;

/** Why this file is no record of the entry on the device, or null. */
export function refusal(
  entry: Entry,
  rules: Rules,
  slug: string,
  file: any,
): string | null {
  const {checksum: sum, ...record} = file ?? {};
  if (sum !== checksum(record)) {
    return 'it was edited after the check';
  }
  const {device, app, engine, date, skip} = record;
  const listed = TEST_DEVICES.find(d => d.slug === slug);
  if (
    !listed ||
    device?.slug !== slug ||
    device.kind !== listed.kind ||
    !count(device.ramBytes) ||
    app?.flavor !== 'e2e' ||
    !VERSION.test(app.version) ||
    !/^[0-9a-f]{40}$/.test(app.commit) ||
    !VERSION.test(engine) ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !(Date.parse(date) <= Date.now())
  ) {
    return 'the device, the app or the date is not valid';
  }
  if (skip !== undefined && runsCard(device.ramBytes, entry.sizeClass)) {
    return 'the device can hold this card';
  }
  // Measure again from the counters. A changed pin, an unknown field, a wrong
  // skip and a wrong pass all make a difference.
  try {
    const again = recordOf(entry, rules, record, skip ? undefined : record);
    return JSON.stringify(again) === JSON.stringify(record)
      ? null
      : 'it does not match the catalog file or its own numbers';
  } catch (e) {
    return (e as Error).message;
  }
}

/** A model is listed when every test device has a pass or is below the mark. */
export const isListed = (records: (CatalogRecord | undefined)[]) =>
  records.every(r => r?.pass || r?.skip === 'below-band') &&
  records.some(r => r?.pass);

/** Every seat group of the selection, its models in rank order. */
export function seatGroups(
  {seats, models}: Catalog,
  has: (category: string, card: string) => boolean = () => true,
) {
  return classes.flatMap(card =>
    categories
      .filter(category => has(category, card))
      .flatMap(category =>
        KIND_CLASSES.map(kind => ({
          name: `${category} ${card} ${kind}`,
          seats: seats[category][card][kind],
          entries: models
            .filter(
              m =>
                m.category === category &&
                m.sizeClass === card &&
                !m.excluded &&
                kindClass(m) === kind,
            )
            .sort((a, b) => a.rank - b.rank),
        })),
      ),
  );
}

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixtures(flags: Record<string, string>) {
  const root = path.resolve(flags.fixtures ?? 'e2e/fixtures');
  const file = path.join(root, 'verified-candidates.json');
  const catalog: Catalog = readJson(file);
  const rules: Rules = readJson(path.join(root, 'catalog-check.json'));
  return {file, catalog, rules, media: path.join(root, 'catalog-media')};
}

/** The media files these models need, checked against catalog-check.json. */
function mediaFiles(entries: Entry[], rules: Rules, root: string) {
  const files = new Map<string, string>();
  for (const kind of new Set(entries.flatMap(kindsOf))) {
    if (kind === 'text') {
      continue;
    }
    const pin = rules.media?.[kind];
    const file = path.join(root, pin?.file ?? '');
    const data = pin && fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (
      !pin ||
      data?.length !== pin.size ||
      createHash('sha256').update(data).digest('hex') !== pin.sha256
    ) {
      throw new Error(`The ${kind} file does not match catalog-check.json`);
    }
    files.set(kind, file);
  }
  return files;
}

export function catalogCheck(
  flags: Record<string, string>,
  out: (s: string) => void,
) {
  const serial = flags.device ?? process.env.ANDROID_SERIAL;
  const card = flags.class ?? 'all';
  const category = flags.category ?? 'all';
  if (
    !serial ||
    !['all', ...classes].includes(card) ||
    !['all', ...categories].includes(category)
  ) {
    throw new Error(
      'Use --device <serial> --category censored|uncensored|all --class small|medium|large|all',
    );
  }
  const {catalog, rules, media} = fixtures(flags);
  const named = flags.model?.split(',');
  const models = catalog.models.filter(
    m =>
      !m.excluded &&
      (category === 'all' || category === m.category) &&
      (card === 'all' || card === m.sizeClass) &&
      (!named || named.includes(m.id)),
  );
  if (!models.length || (named && models.length !== new Set(named).size)) {
    throw new Error('No eligible model, or an unknown one in --model');
  }
  const files = mediaFiles(models, rules, media);
  const {commit, engine} = checkout();
  const {adb, shell, reconnect, device} = connect(serial);
  const runs = classes.filter(c => runsCard(device.ramBytes, c));
  out(
    `${device.slug}: ${(device.ramBytes / 1e9).toFixed(1)} GB of memory, cards: ${runs.join(', ') || 'none'}\n`,
  );
  const root = path.resolve(flags.out ?? 'e2e/reports/catalog', device.slug);
  const recordFile = (m: Entry) => path.join(root, m.id + '.json');
  if (!flags.resume && fs.existsSync(root) && fs.readdirSync(root).length) {
    throw new Error('Use --resume or choose a fresh output directory');
  }
  const version = withReconnect(() => appVersion(adb), reconnect);
  fs.mkdirSync(root, {recursive: true});
  const save = (m: Entry, run?: Parameters<typeof recordOf>[3]) => {
    const app = {version, commit, flavor: 'e2e'};
    const about = {device, app, engine, date: today()};
    const record = recordOf(m, rules, about, run);
    atomic(recordFile(m), {...record, checksum: checksum(record)});
    return record;
  };

  // A model that passes on another device needs a record of this one too, so
  // every model of a card below the mark gets one.
  for (const m of models.filter(x => !runs.includes(x.sizeClass))) {
    save(m);
    out(m.id + ' below-band\n');
  }

  // Leftovers of a broken run. Only this command and the long-answer check
  // write files with this name, and only into the test app's own folder.
  const sweep = () => shell('rm', '-f', folder + '/bench-source-*');
  // The config holds the questions, so it stays out of the records folder.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-check-'));
  const config = path.join(temp, 'bench-config.json');
  const check = (m: Entry) =>
    withReconnect(() => {
      requireIdle(adb);
      const {id, hfModelId, filename, quant, size, sha256, projector} = m;
      const battery = shell('dumpsys', 'battery');
      const disk = shell('df', '-k', '/data');
      if (!ready(battery, disk, size + (projector?.size ?? 0))) {
        const reason = 'battery, temperature or free storage outside limits';
        out(`${id} waits: ${reason}\n`);
        throw new Offline('Device not ready: ' + reason);
      }
      const runId = randomUUID();
      const push = (file: string, name: string) =>
        adb('push', file, folder + '/' + name);
      const source = 'bench-source-' + runId;
      shell('mkdir', '-p', folder);
      sweep();
      if (flags.cache) {
        push(path.join(flags.cache, sha256 + '.gguf'), source + '.gguf');
        if (projector) {
          push(
            path.join(flags.cache, projector.sha256 + '.gguf'),
            source + '-projector.gguf',
          );
        }
      }
      for (const kind of kindsOf(m)) {
        const file = files.get(kind);
        if (file) {
          push(file, `${source}-${kind}${path.extname(file)}`);
        }
      }
      atomic(config, {
        mode: 'catalog_check',
        runId,
        preseeded: !!flags.cache,
        models: [
          {
            id,
            hfModelId,
            quants: [{filename, quant, size, sha256}],
            projector,
          },
        ],
        backends: ['cpu'],
        // The app compares this with its own copy, so it goes out unchanged.
        rules,
      });
      push(config, 'bench-config.json');
      const {report, stats} = observe(
        adb,
        runId,
        'mimir-catalog-check',
        'replies',
      );
      sweep();
      const outcome = report.outcome ?? 'killed';
      if (!OUTCOMES.includes(outcome)) {
        const reason = BLOCKED.get(outcome) ?? 'unknown end';
        throw new Error(`${id} could not be checked: ${reason}`);
      }
      const pins = {runId, id, hfModelId, filename, size, sha256};
      // A process that was lost early leaves no report.
      if (
        (report.outcome || report.id) &&
        (Object.entries(pins).some(([key, value]) => report[key] !== value) ||
          (report.outcome && report.cleanup !== true))
      ) {
        throw new Error('Missing identity or cleanup proof');
      }
      const lost = stats.killed && !stats.exits ? ['unknown'] : [];
      return save(m, {
        outcome,
        load: report.load,
        replies: (report.replies ?? []).map((row: object, i: number) => ({
          ...row,
          peakRssMb: stats.peak[i],
        })),
        newExits: [...(stats.reasons ?? []), ...lost],
      });
    }, reconnect);

  let open = 0;
  try {
    const selected = {...catalog, models};
    for (const group of seatGroups(
      selected,
      (c, s) =>
        (category === 'all' || category === c) &&
        (card === 'all' || card === s) &&
        runs.some(r => r === s),
    )) {
      let left = named ? group.entries.length : group.seats;
      for (const m of group.entries) {
        if (!left) {
          break;
        }
        const kept: CatalogRecord | null =
          flags.resume && fs.existsSync(recordFile(m))
            ? readJson(recordFile(m))
            : null;
        const record =
          kept && kept.app.commit === commit && !kept.skip ? kept : check(m);
        const found = problems(m, rules, record as Run);
        out(`${m.id} ${found.length ? 'fail: ' + found.join('; ') : 'pass'}\n`);
        if (!found.length) {
          left--;
        }
      }
      if (left) {
        out(`open: ${group.name}, ${left} of ${group.seats} seats\n`);
        open += left;
      }
    }
  } finally {
    fs.rmSync(temp, {recursive: true, force: true});
  }
  return open ? 1 : 0;
}

// The style of the catalog file: 1 space after ":" and ",", none in braces.
function inline(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(inline).join(', ')}]`;
  }
  if (value && typeof value === 'object') {
    const rows = Object.entries(value).map(
      ([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`,
    );
    return `{${rows.join(', ')}}`;
  }
  return JSON.stringify(value);
}

/** Changes only the lines of models whose star or records changed. */
function writeStars(file: string, stars: Map<string, TestedOn[] | null>) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const next = lines.map(line => {
    const [, indent, body, end] =
      line.match(/^(\s*)(\{"id": .*\})(,?\r?)$/) ?? [];
    if (!body) {
      return line;
    }
    const entry = JSON.parse(body);
    const testedOn = stars.get(entry.id);
    delete entry.testedOn;
    const changed = inline({
      ...entry,
      star: !!testedOn,
      ...(testedOn ? {testedOn} : {}),
    });
    return changed === body ? line : indent + changed + end;
  });
  fs.writeFileSync(file, next.join('\n'));
}

export function catalogEvidence(
  flags: Record<string, string>,
  out: (s: string) => void,
) {
  const {from} = flags;
  if (!from || !fs.existsSync(from)) {
    throw new Error('Use --from <folder of catalog-check>, then --write');
  }
  const {file, catalog, rules} = fixtures(flags);
  const kept = path.resolve(flags.out ?? 'e2e/baselines/catalog');
  const fresh: [string, CatalogRecord][] = [];
  const read = (root: string, slug: string, m: Entry) => {
    const source = path.join(root, slug, m.id + '.json');
    if (!fs.existsSync(source)) {
      return;
    }
    const record = readJson(source);
    const reason = refusal(m, rules, slug, record);
    if (reason) {
      out(`refused: ${slug} ${m.id}, ${reason}\n`);
      return;
    }
    return record as CatalogRecord;
  };
  const records = new Map(
    catalog.models.map(m => [
      m.id,
      TEST_DEVICES.map(({slug}) => {
        const found = read(from, slug, m);
        if (found) {
          fresh.push([path.join(kept, slug, m.id + '.json'), found]);
        }
        return found ?? read(kept, slug, m);
      }),
    ]),
  );
  if (!fresh.length) {
    throw new Error('No valid record in the folder');
  }

  const stars = new Map<string, TestedOn[] | null>();
  let open = 0;
  for (const {name, seats, entries} of seatGroups(catalog)) {
    let left = seats;
    for (const m of entries) {
      const own = records.get(m.id)!;
      if (left && isListed(own)) {
        left--;
        stars.set(
          m.id,
          TEST_DEVICES.flatMap(({name: device}, i) => {
            const {pass, date, replies} = own[i]!;
            return pass
              ? [{device, date, tokensPerSecond: replies![0].tokensPerSecond!}]
              : [];
          }),
        );
        out(`listed: ${name}, ${m.id}\n`);
      } else if (left && own.some(r => r?.pass)) {
        const missing = TEST_DEVICES.filter((_, i) => !own[i]);
        for (const {slug} of missing) {
          out(`missing: ${m.id} has no record of ${slug}\n`);
        }
      }
    }
    if (left) {
      out(`open: ${name}, ${left} of ${seats} seats\n`);
      open += left;
    }
  }
  if (flags.write) {
    for (const [target, record] of fresh) {
      fs.mkdirSync(path.dirname(target), {recursive: true});
      atomic(target, record);
    }
    writeStars(file, stars);
  }
  return open ? 1 : 0;
}
