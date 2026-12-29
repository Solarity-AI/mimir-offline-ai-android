import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {recordUpdate} from './update-check.ts';

async function main() {
  const serial = process.env.ANDROID_SERIAL;
  if (!serial || !process.stdin.isTTY) {
    throw new Error(
      'Select a test device with ANDROID_SERIAL and use an interactive terminal.',
    );
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const report = await recordUpdate(
      process.argv.slice(2),
      async message => {
        await terminal.question(message);
      },
      (...command) =>
        execFileSync('adb', ['-s', serial, ...command], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024,
        }),
    );
    process.stdout.write(JSON.stringify(report) + '\n');
  } finally {
    terminal.close();
  }
}

main().catch((error: Error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
