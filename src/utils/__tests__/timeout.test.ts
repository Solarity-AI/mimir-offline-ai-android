import {parseTimeoutMs} from '../timeout';

describe('parseTimeoutMs', () => {
  it('parses valid positive seconds strings into whole milliseconds', () => {
    expect(parseTimeoutMs('5')).toBe(5000);
    expect(parseTimeoutMs(' 1.5 ')).toBe(1500);
    expect(parseTimeoutMs('0.001')).toBe(1);
  });

  it('rejects empty, non-positive, non-finite, trailing-garbage, and sub-ms inputs', () => {
    expect(parseTimeoutMs('')).toBeUndefined();
    expect(parseTimeoutMs('   ')).toBeUndefined();
    expect(parseTimeoutMs('0')).toBeUndefined();
    expect(parseTimeoutMs('-5')).toBeUndefined();
    expect(parseTimeoutMs('Infinity')).toBeUndefined();
    expect(parseTimeoutMs('NaN')).toBeUndefined();
    expect(parseTimeoutMs('10abc')).toBeUndefined();
    expect(parseTimeoutMs('5s')).toBeUndefined();
    expect(parseTimeoutMs('12.3.4')).toBeUndefined();
    expect(parseTimeoutMs('0.0001')).toBeUndefined();
  });
});
