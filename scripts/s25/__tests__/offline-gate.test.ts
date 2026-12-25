/**
 * The offline gate: the /proc/net parser, the verdict on a socket log and
 * run-gates.sh against the fake adb.
 */
import {spawnSync} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  buildBenchConfig,
  GATE_PARAMS,
  modelsForGates,
  parseFixtures,
  resolveGates,
} from '../gates';
import {
  findOutboundSockets,
  isListening,
  parseProcNetSockets,
  parseSamples,
  PROTOCOLS,
} from '../offline';
import type {Protocol} from '../offline';
import {buildReport, loadRunEvidence} from '../report';

const {bashPathList, resolveBash} = require('../../lib/bash');

const REPO = path.resolve(__dirname, '../../..');
const FIXTURES_FILE = path.join(REPO, 'e2e/fixtures/s25-models.json');
const APP = 'com.example.app.e2e';
const HEADER = '  sl  local_address rem_address   st tx_queue rx_queue\n';

const row = (local: string, remote: string, state: string, uid = 10123) =>
  `   0: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000 ${uid}        0 1 1 0 100 0 0 10 0`;

const NONE6 = `${'0'.repeat(32)}:0000`;
const LISTENER = row('0100007F:1F90', '00000000:0000', '0A');
const LOOPBACK = row('0100007F:1F90', '0100007F:C350', '01');
// ::ffff:127.0.0.1, how a Java socket shows an IPv4 loopback connection.
const LOOPBACK_MAPPED = row(
  '0000000000000000FFFF00000100007F:1F90',
  '0000000000000000FFFF00000100007F:C350',
  '01',
);
const LOOPBACK6 = row(
  '00000000000000000000000001000000:1F90',
  '00000000000000000000000001000000:C350',
  '01',
);
const REMOTE = row('0F02000A:C001', '0A7100CB:01BB', '01'); // 203.0.113.10:443
const REMOTE_MAPPED = row(
  '0000000000000000FFFF00000F02000A:C002',
  '0000000000000000FFFF00000A7100CB:01BB',
  '02',
);
const REMOTE6 = row(
  'B80D0120000000000000000001000000:C003',
  'B80D0120000000000000000035000000:0035', // 2001:db8::35
  '01',
);

type Tables = Partial<Record<Protocol, string[]>>;

const sample = (step: string, tables: Tables = {}, airplane = '1') =>
  `@@sample ${step} ${airplane}\n${PROTOCOLS.map(
    p =>
      `@@table ${p}\n${HEADER}${(tables[p] ?? []).map(r => `${r}\n`).join('')}`,
  ).join('')}@@end\n`;

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) {
    fs.rmSync(d, {recursive: true, force: true});
  }
});

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-offline-'));
  tmpDirs.push(dir);
  return dir;
}

describe('parseProcNetSockets', () => {
  it('reads addresses, ports and states of both address families', () => {
    expect(
      parseProcNetSockets(`${HEADER}${LISTENER}\n${REMOTE}\n`, 'tcp'),
    ).toEqual([
      {
        protocol: 'tcp',
        localAddress: '127.0.0.1',
        localPort: 8080,
        remoteAddress: '0.0.0.0',
        remotePort: 0,
        state: '0A',
      },
      {
        protocol: 'tcp',
        localAddress: '10.0.2.15',
        localPort: 49153,
        remoteAddress: '203.0.113.10',
        remotePort: 443,
        state: '01',
      },
    ]);
    const six = parseProcNetSockets(
      `${HEADER}${REMOTE6}\n${LOOPBACK_MAPPED}\n`,
      'tcp6',
    );
    expect(six.map(s => s.remoteAddress)).toEqual([
      '2001:db8:0:0:0:0:0:35',
      '127.0.0.1',
    ]);
  });

  it('refuses a missing table and an unreadable row', () => {
    expect(() => parseProcNetSockets('', 'tcp')).toThrow(/no tcp table/);
    expect(() =>
      parseProcNetSockets(`${HEADER}   0: 0100007F:1F9`, 'tcp'),
    ).toThrow(/unreadable tcp/);
    // An IPv6 row in an IPv4 table.
    expect(() => parseProcNetSockets(`${HEADER}${LOOPBACK6}`, 'tcp')).toThrow(
      /unreadable tcp/,
    );
  });
});

describe('findOutboundSockets', () => {
  it('ignores listeners, loopback and sockets without a peer', () => {
    const samples = parseSamples(
      sample('api', {
        tcp: [LISTENER, LOOPBACK],
        tcp6: [LOOPBACK6, LOOPBACK_MAPPED],
        udp: [row('00000000:14E9', '00000000:0000', '07')],
        udp6: [row(NONE6, NONE6, '07')],
      }),
    );
    expect(samples[0].complete).toBe(true);
    expect(samples[0].sockets).toHaveLength(6);
    expect(samples[0].sockets.filter(isListening)).toHaveLength(1);
    expect(findOutboundSockets(samples)).toEqual([]);
  });

  it('names each remote endpoint 1 time per step', () => {
    const chat = sample('chat', {tcp: [REMOTE], tcp6: [REMOTE_MAPPED]});
    const found = findOutboundSockets(
      parseSamples(chat + chat + sample('api', {udp6: [REMOTE6]})),
    );
    expect(found).toEqual([
      {step: 'chat', protocol: 'tcp', remote: '203.0.113.10:443'},
      {step: 'chat', protocol: 'tcp6', remote: '203.0.113.10:443'},
      {step: 'api', protocol: 'udp6', remote: '[2001:db8:0:0:0:0:0:35]:53'},
    ]);
  });
});

describe('offline gate selection', () => {
  const fx = parseFixtures(JSON.parse(fs.readFileSync(FIXTURES_FILE, 'utf8')));

  it('runs only by name, last, and downloads no model', () => {
    for (const set of ['all', 'mvp', 'bench']) {
      expect(resolveGates(set)).not.toContain('offline');
    }
    expect(resolveGates('offline')).toEqual(['offline']);
    expect(resolveGates('offline,cycles')).toEqual([
      'models',
      'cycles',
      'offline',
    ]);
    expect(modelsForGates(fx, ['models', 'offline'])).toEqual(fx.models);
    expect(() => buildBenchConfig('offline', fx, ['offline'], [])).toThrow(
      /benchmark runner/,
    );
  });
});

describe('offline gate verdict', () => {
  const STEPS = GATE_PARAMS.offline.steps;

  function verdict(
    over: {log?: string; waits?: Record<string, string>; crash?: string} = {},
  ) {
    const dir = tmp();
    const gate = path.join(dir, 'gates/offline');
    fs.mkdirSync(gate, {recursive: true});
    fs.copyFileSync(FIXTURES_FILE, path.join(dir, 'fixtures.json'));
    fs.writeFileSync(
      path.join(dir, 'run.env'),
      `APP_ID=${APP}\nGATES=offline\n`,
    );
    fs.writeFileSync(
      path.join(gate, 'attempts.tsv'),
      STEPS.map(
        (s, i) => `${i + 1}\t${s}\t${over.waits?.[s] ?? 'done'}\t-\t-\t-\n`,
      ).join(''),
    );
    fs.writeFileSync(path.join(gate, 'crash.log'), over.crash ?? '');
    fs.writeFileSync(path.join(gate, 'sockets.log'), over.log ?? log());
    return buildReport(loadRunEvidence(dir)).report.gates[0];
  }

  const log = (replace: Record<string, string> = {}) =>
    STEPS.map(
      s =>
        replace[s] ??
        sample(s, s === 'api' ? {tcp: [LISTENER, LOOPBACK]} : {}).repeat(3),
    ).join('');

  it('passes when all features ran with loopback sockets only', () => {
    const g = verdict();
    expect(g.problems).toEqual([]);
    expect(g.status).toBe('pass');
    expect(g.metrics).toMatchObject({samples: 15, outbound_sockets: 0});
  });

  it.each([
    [
      'an outbound socket',
      {log: log({chat: sample('chat', {tcp: [REMOTE]}).repeat(3)})},
      'chat: outbound tcp socket to 203.0.113.10:443',
    ],
    [
      'a feature that did not work',
      {waits: {'text-to-speech': 'failed'}},
      'text-to-speech "failed"',
    ],
    [
      'too few samples',
      {log: log({chat: sample('chat').repeat(2)})},
      'chat: 2 of 3 socket samples',
    ],
    [
      'a sample the phone did not finish',
      {
        log: log({
          chat:
            sample('chat').repeat(3) + sample('chat').replace('@@end\n', ''),
        }),
      },
      'chat: 1 socket sample(s) are incomplete',
    ],
    [
      'airplane mode turned off in between',
      {log: log({chat: sample('chat').repeat(3) + sample('chat', {}, '0')})},
      'chat: airplane mode was not on the whole time',
    ],
    [
      'an API step without a server',
      {log: log({api: sample('api').repeat(3)})},
      'api: the app listened on no port',
    ],
    [
      'a crash',
      {crash: `F DEBUG : pid: 1, name: x  >>> ${APP} <<<\n`},
      '1 native crash(es) in logcat',
    ],
  ])('fails on %s', (_name, over, problem) => {
    const g = verdict(over);
    expect(g.status).toBe('fail');
    expect(g.problems).toEqual([problem]);
  });
});

describe('run-gates.sh --gates offline', () => {
  function run(input: string, env: Record<string, string> = {}) {
    const dir = tmp();
    const adb = path.join(dir, 'adb');
    const out = path.join(dir, 'out');
    fs.copyFileSync(path.join(__dirname, 'fixtures/fake-adb.js'), adb);
    fs.chmodSync(adb, 0o755);
    const res = spawnSync(
      resolveBash(),
      [
        path.join(REPO, 'scripts/s25/run-gates.sh'),
        '--gates',
        'offline',
        '--out',
        out,
      ],
      {
        cwd: REPO,
        encoding: 'utf8',
        input,
        timeout: 100_000,
        env: {
          PATH: bashPathList([
            dir,
            path.dirname(process.execPath),
            '/usr/bin:/bin:/usr/sbin:/sbin',
          ]),
          HOME: dir,
          FAKE_ADB_STATE: dir,
          FAKE_ADB_FIXTURES: FIXTURES_FILE,
          FAKE_ADB_AIRPLANE: '1',
          S25_APP_ID: APP,
          S25_OFFLINE_INTERVAL_S: '0',
          ...env,
        } as unknown as NodeJS.ProcessEnv,
      },
    );
    const read = (name: string) => {
      const file = path.join(out, name);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    return {
      code: res.status,
      text: `${res.stdout}${res.stderr}`,
      gate: JSON.parse(read('report.json')).gates[0],
      sockets: read('gates/offline/sockets.log'),
      calls: fs.readFileSync(path.join(dir, 'calls.log'), 'utf8'),
    };
  }

  const YES = '\n' + 'y\n'.repeat(GATE_PARAMS.offline.steps.length);

  it('samples every feature and keeps no socket of another app', () => {
    const other = row('0F02000A:C009', '0A7100CB:01BB', '01', 10999);
    const r = run(YES, {
      FAKE_ADB_NET: JSON.stringify({tcp: [LISTENER, LOOPBACK, other]}),
    });
    expect(r.gate.problems).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.sockets).toContain('0100007F:1F90');
    expect(r.sockets).not.toContain('10999');
    // It uses the installed models: nothing is pushed or downloaded.
    expect(r.calls).not.toMatch(/push|bench-config|am start/);
  }, 120_000);

  it('fails on an outbound socket of the app', () => {
    const r = run(YES, {
      FAKE_ADB_NET: JSON.stringify({tcp: [LISTENER, REMOTE]}),
    });
    expect(r.code).toBe(1);
    expect(r.gate.status).toBe('fail');
    expect(r.text).toContain('chat: outbound tcp socket to 203.0.113.10:443');
  }, 120_000);

  it('does not run without airplane mode or without a person', () => {
    const online = run(YES, {FAKE_ADB_AIRPLANE: '0'});
    expect(online.code).toBe(1);
    expect(online.gate).toMatchObject({
      status: 'not_run',
      summary: 'airplane mode is off, or adb lost the phone',
    });
    const alone = run('');
    expect(alone.code).toBe(1);
    expect(alone.gate).toMatchObject({
      status: 'not_run',
      summary: 'needs a person at the terminal',
    });
  }, 120_000);
});
