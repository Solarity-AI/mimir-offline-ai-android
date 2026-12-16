// Entry point for device and local evaluation commands on Node >= 22.18.
import {parseArgs} from 'node:util';
import {runCli} from './commands.ts';
import {deskTests} from './desk-tests.ts';

async function main(args: string[]) {
  if (args[0] !== 'desk-tests') {
    return runCli(args);
  }
  const options = Object.fromEntries(
    ['model', 'gguf', 'input', 'server', 'out', 'fixtures'].map(key => [
      key,
      {type: 'string' as const},
    ]),
  );
  const {values} = parseArgs({args: args.slice(1), options});
  return deskTests(values as Record<string, string>);
}

main(process.argv.slice(2)).then(
  code => {
    process.exitCode = code;
  },
  () => {
    process.stderr.write('Invalid evaluation options\n');
    process.exitCode = 2;
  },
);
