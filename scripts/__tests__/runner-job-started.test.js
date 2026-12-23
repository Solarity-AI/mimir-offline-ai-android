/**
 * The runner's job-started hook refuses fork pull requests and
 * pull_request_target jobs before any workflow step runs.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {resolveBash} = require('../lib/bash');

const BASH = resolveBash();

const HOOK = path.join(__dirname, '..', 'ci', 'runner-job-started.sh');
const REPO = 'Solarity-AI/mimir-offline-ai-android';

const run = (eventName, payload) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-hook-'));
  const eventPath = path.join(dir, 'event.json');
  fs.writeFileSync(eventPath, JSON.stringify(payload ?? {}));
  const result = spawnSync(BASH, [HOOK], {
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_REPOSITORY: REPO,
      GITHUB_EVENT_PATH: eventPath,
    },
    encoding: 'utf8',
  });
  fs.rmSync(dir, {recursive: true, force: true});
  return result.status;
};

const pr = headRepo => ({pull_request: {head: {repo: {full_name: headRepo}}}});

describe('runner job-started hook', () => {
  it('runs pull requests from a branch of this repository', () => {
    expect(run('pull_request', pr(REPO))).toBe(0);
  });

  it('refuses pull requests from a fork', () => {
    expect(run('pull_request', pr('someone/mimir-offline-ai-android'))).toBe(1);
  });

  it('refuses a pull request event with no head repository', () => {
    expect(run('pull_request', {pull_request: {head: {repo: null}}})).toBe(1);
  });

  it('refuses pull_request_target jobs', () => {
    expect(run('pull_request_target', pr(REPO))).toBe(1);
  });

  it('runs manual and push jobs', () => {
    expect(run('workflow_dispatch', {})).toBe(0);
    expect(run('push', {})).toBe(0);
  });
});
