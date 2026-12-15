const jestConfig = require('../../jest.config');

describe('jest.config.js testTimeout', () => {
  it('sets testTimeout strictly above 5000 ms waitFor calls and heavy screen renders', () => {
    expect(typeof jestConfig.testTimeout).toBe('number');
    expect(jestConfig.testTimeout).toBeGreaterThanOrEqual(15000);
  });
});
