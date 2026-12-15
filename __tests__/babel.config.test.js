const babelConfig = require('../babel.config');

const ENV_KEYS = [
  'BABEL_ENV',
  'NODE_ENV',
  'E2E_BUILD',
  'E2E_SKIP_ONBOARDING',
  'PLUS_STORE_GATE',
];

let saved;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  ENV_KEYS.forEach(key => delete process.env[key]);
  process.env.BABEL_ENV = 'production';
});

afterEach(() => {
  ENV_KEYS.forEach(key => {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  });
});

function evaluate(env) {
  Object.assign(process.env, env);
  let cacheKey;
  const config = babelConfig({
    cache: {
      using: fn => {
        cacheKey = fn();
        return cacheKey;
      },
    },
  });
  const define = config.plugins.find(
    plugin => Array.isArray(plugin) && plugin[0] === 'transform-define',
  );
  return {cacheKey, defines: define && define[1]};
}

describe('build-time defines', () => {
  it.each([
    [{}, {__E2E__: false, __E2E_SKIP_ONBOARDING__: false}],
    [{E2E_BUILD: 'true'}, {__E2E__: true, __E2E_SKIP_ONBOARDING__: true}],
    [
      {E2E_BUILD: 'true', E2E_SKIP_ONBOARDING: 'false'},
      {__E2E__: true, __E2E_SKIP_ONBOARDING__: false},
    ],
    [{E2E_BUILD: '1'}, {__E2E__: false, __E2E_SKIP_ONBOARDING__: false}],
  ])('bundling env %j defines %j', (env, expected) => {
    expect(evaluate(env).defines).toEqual(expected);
  });

  it('defines no purchase gate', () => {
    expect(evaluate({PLUS_STORE_GATE: 'true'}).defines).not.toHaveProperty(
      '__PLUS_STORE_GATE__',
    );
  });

  it('puts the E2E flag in the babel cache key', () => {
    const prod = evaluate({}).cacheKey;
    const e2e = evaluate({E2E_BUILD: 'true'}).cacheKey;
    expect(e2e).not.toEqual(prod);
  });

  it('is not defined under jest, which sets the globals instead', () => {
    expect(evaluate({BABEL_ENV: 'test'}).defines).toBeUndefined();
  });
});
