// Entry point for run-gates.sh: `node scripts/s25/cli.ts <command> ...`.
// Needs Node >= 22.18 (runs TypeScript by type stripping). See commands.ts.
import {runCli} from './commands.ts';

process.exitCode = runCli(process.argv.slice(2));
