import {CalculateEngine} from '../CalculateEngine';

describe('CalculateEngine', () => {
  const engine = new CalculateEngine();

  it('exposes name "calculate"', () => {
    expect(engine.name).toBe('calculate');
  });

  it('evaluates basic arithmetic', async () => {
    const result = await engine.execute({expression: '2 + 3'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('2 + 3 = 5');
  });

  it('evaluates division with precision', async () => {
    const result = await engine.execute({expression: '10 / 3'});
    expect(result.type).toBe('text');
    expect(result.summary).toMatch(/^10 \/ 3 = 3\.33333/);
  });

  it('evaluates exponentiation', async () => {
    const result = await engine.execute({expression: '2^10'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('2^10 = 1024');
  });

  it('evaluates sqrt', async () => {
    const result = await engine.execute({expression: 'sqrt(144)'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('sqrt(144) = 12');
  });

  it('evaluates trigonometric functions', async () => {
    const result = await engine.execute({expression: 'sin(PI / 2)'});
    expect(result.type).toBe('text');
    expect(result.summary).toMatch(/sin\(PI \/ 2\) = 1/);
  });

  it('respects custom precision parameter', async () => {
    const result = await engine.execute({
      expression: '1 / 3',
      precision: 4,
    });
    expect(result.type).toBe('text');
    expect(result.summary).toBe('1 / 3 = 0.3333');
  });

  it('falls back to default precision for out-of-range, non-integer, or NaN precision', async () => {
    for (const precision of [0, -3, 101, 1.5, Number.NaN, Infinity]) {
      const result = await engine.execute({
        expression: '1 / 3',
        precision,
      });
      expect(result.type).toBe('text');
      expect(result.summary).toBe('1 / 3 = 0.3333333333');
    }
  });

  it('returns error for empty expression', async () => {
    const result = await engine.execute({expression: ''});
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.errorMessage).toMatch(/expression argument is required/);
    }
  });

  it('returns error for missing expression', async () => {
    const result = await engine.execute({});
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.errorMessage).toMatch(/expression argument is required/);
    }
  });

  it('returns error for invalid expression', async () => {
    const result = await engine.execute({expression: '2 +'});
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.summary).toMatch(/failed to evaluate/);
    }
  });

  it('rejects JavaScript code (no eval)', async () => {
    const result = await engine.execute({
      expression: 'process.exit(1)',
    });
    expect(result.type).toBe('error');
  });

  it('rejects function constructor attacks', async () => {
    const result = await engine.execute({
      expression: 'constructor.constructor("return this")()',
    });
    expect(result.type).toBe('error');
  });

  // --- Additional edge cases ---

  it('handles division by zero (returns Infinity)', async () => {
    const result = await engine.execute({expression: '1 / 0'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('1 / 0 = Infinity');
  });

  it('handles negative division by zero', async () => {
    const result = await engine.execute({expression: '-1 / 0'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('-1 / 0 = -Infinity');
  });

  it('handles very large numbers without crash', async () => {
    const result = await engine.execute({expression: '2^1000'});
    expect(result.type).toBe('text');
    // Should not error, value is Infinity for floats beyond range
    expect(result.summary).toMatch(/2\^1000 = /);
  });

  it('rejects require() injection', async () => {
    const result = await engine.execute({
      expression: 'require("child_process")',
    });
    expect(result.type).toBe('error');
  });

  it('rejects import() injection', async () => {
    const result = await engine.execute({
      expression: 'import("fs")',
    });
    expect(result.type).toBe('error');
  });

  it('evaluates parenthesized sub-expressions', async () => {
    const result = await engine.execute({expression: '(2 + 3) * 4'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('(2 + 3) * 4 = 20');
  });

  it('evaluates modulo operator', async () => {
    const result = await engine.execute({expression: '10 % 3'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('10 % 3 = 1');
  });

  it('handles non-string expression argument gracefully', async () => {
    const result = await engine.execute({expression: 42 as any});
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.errorMessage).toMatch(/expression argument is required/);
    }
  });

  it('handles negative results', async () => {
    const result = await engine.execute({expression: '3 - 10'});
    expect(result.type).toBe('text');
    expect(result.summary).toBe('3 - 10 = -7');
  });

  it('evaluates log/ln functions', async () => {
    const result = await engine.execute({expression: 'log(E)'});
    expect(result.type).toBe('text');
    expect(result.summary).toMatch(/log\(E\) = 1/);
  });

  // SEC-2: the parser defaults `allowMemberAccess: true`, which exposes
  // `(0).constructor.constructor("…")()` as a sandbox escape on any RN
  // runtime where Hermes is disabled and Function() can be invoked. The
  // engine pins the parser to `{allowMemberAccess: false}` so member
  // access expressions are rejected at parse time.
  it('rejects member-access expressions (sandbox-escape lockdown)', async () => {
    const result = await engine.execute({
      expression: '(0).constructor.constructor("return 1")()',
    });
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.summary).toMatch(/failed to evaluate/);
    }
  });

  // expr-eval 2.0.2 resolved these names through Object.prototype, so an
  // expression could reach and call the Object constructor.
  it.each(['constructor', '__proto__', 'map(constructor, [1])'])(
    'rejects the prototype name in %s',
    async expression => {
      const result = await engine.execute({expression});
      expect(result.type).toBe('error');
      if (result.type === 'error') {
        expect(result.errorMessage).toMatch(/prototype access/);
      }
    },
  );

  it('rejects recursive function definitions, assignments, and string concatenation (DoS lockdown)', async () => {
    for (const expression of [
      'f(n) = n <= 0 ? 1 : f(n-1) + f(n-1); f(10)',
      'a = "x"; a = a || a; a',
      '"x" || "y"',
    ]) {
      const result = await engine.execute({expression});
      expect(result.type).toBe('error');
    }
  });

  it('rejects excessively long expressions before parsing', async () => {
    const result = await engine.execute({expression: '1+'.repeat(1500) + '1'});
    expect(result.type).toBe('error');
    if (result.type === 'error') {
      expect(result.errorMessage).toMatch(/length|too long/i);
    }
  });

  it('evaluates documented lowercase pi and e constants (e.g. sin(pi/2))', async () => {
    const sinResult = await engine.execute({expression: 'sin(pi/2)'});
    expect(sinResult.type).toBe('text');
    expect(sinResult.summary).toBe('sin(pi/2) = 1');

    const logResult = await engine.execute({expression: 'log(e)'});
    expect(logResult.type).toBe('text');
    expect(logResult.summary).toBe('log(e) = 1');
  });
});
