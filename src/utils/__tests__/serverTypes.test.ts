import {
  SERVER_TYPE_DROPDOWN_OPTIONS,
  SERVER_TYPE_OPTIONS,
  seedServerType,
  toServerType,
} from '../serverTypes';

describe('serverTypes', () => {
  describe('toServerType', () => {
    it.each(SERVER_TYPE_OPTIONS)('accepts exact server type %s', type => {
      expect(toServerType(type)).toBe(type);
    });

    it.each(['', 'Llama.CPP', 'openai', null, undefined, 42, {}])(
      'maps unrecognized value %p to unknown',
      raw => {
        expect(toServerType(raw)).toBe('unknown');
      },
    );
  });

  describe('SERVER_TYPE_DROPDOWN_OPTIONS', () => {
    it('maps every server type option with matching value, label, and testID', () => {
      expect(SERVER_TYPE_DROPDOWN_OPTIONS).toEqual(
        SERVER_TYPE_OPTIONS.map(option => ({
          value: option,
          label: option,
          testID: `server-type-option-${option}`,
        })),
      );
    });
  });

  describe('seedServerType', () => {
    it('returns the detected server type when present', () => {
      expect(seedServerType('vLLM', 'https://api.openai.com/v1')).toBe('vLLM');
      expect(seedServerType('llama.cpp', 'http://localhost:8080')).toBe(
        'llama.cpp',
      );
    });

    it.each([
      'https://api.openai.com/v1',
      'https://API.OPENAI.COM/v1',
      'https://us.api.openai.com/v1',
      'https://eu.API.OpenAI.com/v1',
    ])('seeds OpenAI for %s when detection is undefined', url => {
      expect(seedServerType(undefined, url)).toBe('OpenAI');
    });

    it.each([
      'https://notapi.openai.com/v1',
      'https://evil-api.openai.com/v1',
      'https://fakeapi.openai.com/v1',
      'https://api.openai.com.evil.com/v1',
      'http://localhost:8080/v1',
      '',
      'not-a-url',
    ])('returns unknown for non-OpenAI or malformed URL %s', url => {
      expect(seedServerType(undefined, url)).toBe('unknown');
    });
  });
});
