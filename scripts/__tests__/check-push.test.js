const {plan} = require('../check-push');

const all = () => true;
const whats = cmds => cmds.map(c => c.what);

describe('check-push plan', () => {
  it('runs nothing for a docs-only change', () => {
    expect(plan(['README.md', 'docs/x.md'], all)).toEqual([]);
  });

  it('lints, type-checks both packages and runs related tests without coverage for an app TS change', () => {
    const cmds = plan(['src/utils/types.ts'], all);
    expect(whats(cmds)).toEqual([
      'lint',
      'typecheck',
      'e2e typecheck',
      'related unit tests',
    ]);
    const jest = cmds[3];
    expect(jest.args).toContain('--findRelatedTests');
    expect(jest.args).toContain('--coverage=false');
    expect(jest.args).toContain('src/utils/types.ts');
  });

  it('type-checks only the e2e package for an e2e-only change', () => {
    const cmds = plan(['e2e/specs/a.spec.ts'], all);
    expect(whats(cmds)).toEqual(['lint', 'e2e typecheck']);
  });

  it('runs the whole unit suite when a root config changes', () => {
    const cmds = plan(['jest.config.js'], all);
    expect(whats(cmds)).toContain('unit tests (all, a root config changed)');
    expect(whats(cmds)).not.toContain('related unit tests');
  });

  it('does not lint or test a deleted file but still type-checks', () => {
    const cmds = plan(['src/gone.ts'], () => false);
    expect(whats(cmds)).toEqual(['typecheck', 'e2e typecheck']);
  });
});
