/**
 * #276: Metro sizes its transform pool from the host's cores, which the
 * release container's CPU cap does not change. METRO_MAX_WORKERS must reach
 * the Metro config the bundle command loads.
 */
const path = require('path');

const CONFIG = path.join(__dirname, '..', '..', 'metro.config.js');

const loadWith = value => {
  const saved = process.env.METRO_MAX_WORKERS;
  if (value === undefined) {
    delete process.env.METRO_MAX_WORKERS;
  } else {
    process.env.METRO_MAX_WORKERS = value;
  }
  try {
    let config;
    jest.isolateModules(() => {
      config = require(CONFIG);
    });
    return config;
  } finally {
    if (saved === undefined) {
      delete process.env.METRO_MAX_WORKERS;
    } else {
      process.env.METRO_MAX_WORKERS = saved;
    }
  }
};

describe('metro.config.js worker cap', () => {
  it('uses METRO_MAX_WORKERS as maxWorkers', () => {
    expect(loadWith('1').maxWorkers).toBe(1);
    expect(loadWith('3').maxWorkers).toBe(3);
  });

  it("keeps Metro's default when the variable is unset or invalid", () => {
    const defaults = loadWith(undefined).maxWorkers;
    expect(defaults).toBeGreaterThanOrEqual(1);
    expect(loadWith('0').maxWorkers).toBe(defaults);
    expect(loadWith('abc').maxWorkers).toBe(defaults);
  });
});
