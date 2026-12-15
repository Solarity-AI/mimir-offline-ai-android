import {generateLocalApiToken} from '../token';

describe('generateLocalApiToken', () => {
  it('generates distinct high-entropy mimir_ bearer tokens', () => {
    const first = generateLocalApiToken();
    const second = generateLocalApiToken();

    expect(first).toMatch(/^mimir_[0-9a-f]{48}$/);
    expect(second).toMatch(/^mimir_[0-9a-f]{48}$/);
    expect(first).not.toBe(second);
  });
});
