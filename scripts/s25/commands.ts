/**
 * Subcommands behind `node scripts/s25/cli.ts`, the one bridge between
 * run-gates.sh and the TypeScript gate logic. Kept apart from cli.ts so the
 * tests can call them in-process.
 *
 *   plan         --gates <spec> --backends <spec>      shell assignments
 *   bench-config <gate> --gates <spec> --backends <spec>  bench-config JSON
 *   models       --gates <spec>                        key, file, sha, size
 *   model        <gate>                                the gate's own model
 *   report       --in <dir> [--baseline <file>]        builds the report
 *   crash-log    --app <id> --out <file>              keeps the app's crashes
 *                                                     from a logcat dump on stdin
 *   catalog-check    --device <serial> --category <c> --class <s>
 *                                                     1 record per catalog model
 *   catalog-evidence --from <dir> [--write]            keeps the valid records,
 *                                                     sets star and testedOn
 *
 * Every command takes `--fixtures <file>` (default:
 * e2e/fixtures/s25-models.json under the working directory). The 2 catalog
 * commands take the fixtures folder there (default: e2e/fixtures).
 * Exit codes: 0 ok (report: every gate passed), 1 a gate failed,
 * 2 bad input.
 */

import * as fs from 'fs';
import * as path from 'path';
import {catalogCheck, catalogEvidence} from './catalog-check.ts';
import {verifyModels} from './verify-models.ts';

import type {BenchmarkMatrixReport} from '../../e2e/scripts/benchmark-compare.ts';
import {
  buildBenchConfig,
  GATE_IDS,
  modelByKey,
  modelsForGates,
  parseFixtures,
  renderShellPlan,
  resolveBackends,
  resolveGates,
  shellPlan,
} from './gates.ts';
import type {GateId, S25Model} from './gates.ts';
import {
  buildReport,
  filterCrashLog,
  loadRunEvidence,
  renderMarkdown,
} from './report.ts';

export interface CliIo {
  out: (s: string) => void;
  err: (s: string) => void;
}

const defaultIo: CliIo = {
  out: s => process.stdout.write(s),
  err: s => process.stderr.write(s),
};

function parseFlags(argv: string[]): {
  positional: string[];
  flags: Record<string, string>;
} {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      if (a === '--resume' || a === '--write') {
        flags[a.slice(2)] = 'true';
        continue;
      }
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) {
        throw new Error(`${a} needs a value`);
      }
      flags[a.slice(2)] = v;
      i++;
    } else {
      positional.push(a);
    }
  }
  return {positional, flags};
}

const modelLine = (m: S25Model) =>
  [m.key, m.filename, m.sha256, String(m.size)].join('\t');

export function runCli(argv: string[], io: CliIo = defaultIo): number {
  const [cmd, ...rest] = argv;
  try {
    const {positional, flags} = parseFlags(rest);
    const fixturesFile =
      flags.fixtures ??
      path.resolve(process.cwd(), 'e2e/fixtures/s25-models.json');
    const loadFx = () =>
      parseFixtures(JSON.parse(fs.readFileSync(fixturesFile, 'utf8')));
    const gates = () => resolveGates(flags.gates ?? 'all');
    const backends = () => resolveBackends(flags.backends ?? 'cpu,gpu');

    switch (cmd) {
      case 'verify-models':
        return verifyModels(flags, io.out);
      case 'catalog-check':
        return catalogCheck(flags, io.out);
      case 'catalog-evidence':
        return catalogEvidence(flags, io.out);
      case 'plan': {
        loadFx();
        io.out(renderShellPlan(shellPlan(gates(), backends())) + '\n');
        return 0;
      }
      case 'bench-config': {
        const gate = positional[0] as GateId;
        if (!(GATE_IDS as readonly string[]).includes(gate)) {
          throw new Error(`bench-config needs a gate id, got "${gate ?? ''}"`);
        }
        const cfg = buildBenchConfig(gate, loadFx(), gates(), backends());
        io.out(JSON.stringify(cfg, null, 2) + '\n');
        return 0;
      }
      case 'models': {
        const lines = modelsForGates(loadFx(), gates()).map(modelLine);
        io.out(lines.length ? lines.join('\n') + '\n' : '');
        return 0;
      }
      case 'model': {
        const gate = positional[0];
        const fx = loadFx();
        if (
          gate !== 'download' &&
          gate !== 'corrupt' &&
          gate !== 'cold-load' &&
          gate !== 'cycles' &&
          gate !== 'lifecycle'
        ) {
          throw new Error(`model needs a single-model gate, got "${gate}"`);
        }
        io.out(modelLine(modelByKey(fx, fx.roles[gate])) + '\n');
        return 0;
      }
      case 'report': {
        const dir = flags.in;
        if (!dir) {
          throw new Error('report needs --in <run dir>');
        }
        const run = loadRunEvidence(dir);
        let baseline: BenchmarkMatrixReport | null = null;
        let baselineName = 'none';
        if (flags.baseline && fs.existsSync(flags.baseline)) {
          baseline = JSON.parse(fs.readFileSync(flags.baseline, 'utf8'));
          baselineName = path.basename(flags.baseline);
        }
        const {report, median} = buildReport(run, {baseline, baselineName});
        const md = renderMarkdown(report);
        fs.writeFileSync(
          path.join(dir, 'report.json'),
          JSON.stringify(report, null, 2) + '\n',
        );
        fs.writeFileSync(path.join(dir, 'report.md'), md);
        if (median) {
          fs.writeFileSync(
            path.join(dir, 'benchmark-median.json'),
            JSON.stringify(median, null, 2) + '\n',
          );
        }
        io.out(md);
        return report.overall === 'pass' ? 0 : 1;
      }
      case 'crash-log': {
        if (!flags.app || !flags.out) {
          throw new Error('crash-log needs --app <id> and --out <file>');
        }
        const raw = fs.readFileSync(flags.in ?? 0, 'utf8');
        fs.writeFileSync(flags.out, filterCrashLog(raw, flags.app));
        return 0;
      }
      default:
        throw new Error(
          `unknown command "${cmd ?? ''}"; use verify-models, catalog-check, catalog-evidence, plan, bench-config, models, model, report or crash-log`,
        );
    }
  } catch (e) {
    io.err(`s25: ${(e as Error).message}\n`);
    return 2;
  }
}
