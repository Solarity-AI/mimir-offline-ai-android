const {waitFor} = require('@testing-library/react-native');
const jestConfig = require('../../jest.config');

describe('jest and testing-library timeouts', () => {
  it('sets testTimeout >= 15000 ms strictly above 5000 ms waitFor windows', () => {
    expect(typeof jestConfig.testTimeout).toBe('number');
    expect(jestConfig.testTimeout).toBeGreaterThanOrEqual(15000);
  });

  it('configures default waitFor timeout strictly above 1000 ms', async () => {
    jest.useFakeTimers();
    let ready = false;
    setTimeout(() => {
      ready = true;
    }, 2500);

    await waitFor(() => {
      expect(ready).toBe(true);
    });
  });
});
