/**
 * Guards JS-only CI dependency install speed: ci.yml skips native llama.rn
 * binary downloads and OpenCL header cloning, while native Android build and
 * release workflows keep them enabled.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH =
  process.platform === 'win32'
    ? fs.existsSync(GIT_BASH)
      ? GIT_BASH
      : 'bash'
    : 'bash';

describe('CI workflow native artifact skipping', () => {
  it('sets RNLLAMA_SKIP_POSTINSTALL=1 on Install dependencies in ci.yml', () => {
    const ci = read(path.join('.github', 'workflows', 'ci.yml'));
    const installBlock = ci
      .split('- name: Install dependencies')[1]
      ?.split('\n      - name:')[0];
    expect(installBlock).toBeDefined();
    expect(installBlock).toMatch(/RNLLAMA_SKIP_POSTINSTALL:\s*['"]?1['"]?/);
  });

  it('runs e2e script unit test suites in ci.yml', () => {
    const ci = read(path.join('.github', 'workflows', 'ci.yml'));
    const e2eTestBlock = ci
      .split('- name: Unit tests (e2e scripts)')[1]
      ?.split('\n      - name:')[0];
    expect(e2eTestBlock).toBeDefined();
    expect(e2eTestBlock).toContain('working-directory: e2e');
    expect(e2eTestBlock).toContain('yarn test:run-e2e');
    expect(e2eTestBlock).toContain('yarn test:analyze-tts-audio');
  });

  it('keeps native llama.rn postinstall enabled in android-build.yml and release.yml', () => {
    for (const name of ['android-build.yml', 'release.yml']) {
      const wf = read(path.join('.github', 'workflows', name));
      expect(wf).not.toContain('RNLLAMA_SKIP_POSTINSTALL');
    }
  });

  it('skips cloning OpenCL-Headers in scripts/postinstall.sh when RNLLAMA_SKIP_POSTINSTALL=1', () => {
    const scriptPath = path.join(ROOT, 'scripts', 'postinstall.sh');
    expect(fs.readFileSync(scriptPath).includes(13)).toBe(false);

    const syntax = spawnSync(BASH, ['-n', scriptPath], {encoding: 'utf8'});
    expect(syntax.status).toBe(0);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimir-postinstall-'));
    try {
      const fakeBin = path.join(tmp, 'bin');
      const callsLog = path.join(tmp, 'calls.log');
      fs.mkdirSync(fakeBin);

      const toPosix = p =>
        process.platform === 'win32'
          ? p
              .replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
              .replace(/\\/g, '/')
          : p;

      const fakeBinPosix = toPosix(fakeBin);
      const callsLogPosix = toPosix(callsLog);
      const scriptPosix = toPosix(scriptPath);

      const writeStub = (name, body) => {
        const p = path.join(fakeBin, name);
        fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, {mode: 0o755});
      };
      writeStub('npx', `echo "npx $*" >> "${callsLogPosix}"`);
      writeStub('git', `echo "git $*" >> "${callsLogPosix}"`);

      const runPostinstall = extraEnv =>
        spawnSync(
          BASH,
          [
            '-c',
            'export PATH="$1:$PATH"; exec bash "$2"',
            '--',
            fakeBinPosix,
            scriptPosix,
          ],
          {
            cwd: tmp,
            encoding: 'utf8',
            env: extraEnv,
          },
        );

      const skipped = runPostinstall({
        ...process.env,
        RNLLAMA_SKIP_POSTINSTALL: '1',
      });
      expect(skipped.status).toBe(0);
      const skipCalls = fs.readFileSync(callsLog, 'utf8');
      expect(skipCalls).toContain('npx patch-package --error-on-fail');
      expect(skipCalls).not.toContain('git clone');

      fs.writeFileSync(callsLog, '');
      const envWithoutSkip = {...process.env};
      delete envWithoutSkip.RNLLAMA_SKIP_POSTINSTALL;
      const normal = runPostinstall(envWithoutSkip);
      expect(normal.status).toBe(0);
      const normalCalls = fs.readFileSync(callsLog, 'utf8');
      expect(normalCalls).toContain('npx patch-package --error-on-fail');
      expect(normalCalls).toContain('git clone --depth 1');
    } finally {
      fs.rmSync(tmp, {recursive: true, force: true});
    }
  });
});
