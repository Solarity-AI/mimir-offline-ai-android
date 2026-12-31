import {
  createStateLayer,
  getContrastColor,
  mixColors,
  hexToRGBA,
  isLightColor,
  stateLayerOpacity,
  withOpacity,
} from '../colorUtils';

describe('colorUtils', () => {
  describe('hexToRGBA', () => {
    it('converts 6-digit hex with and without leading #', () => {
      expect(hexToRGBA('#1a2b3c', 0.5)).toBe('rgba(26, 43, 60, 0.5)');
      expect(hexToRGBA('FFFFFF')).toBe('rgba(255, 255, 255, 1)');
      expect(hexToRGBA('#000000', 0)).toBe('rgba(0, 0, 0, 0)');
    });

    it('expands 3-digit shorthand hex without producing NaN', () => {
      expect(hexToRGBA('#fff', 0.5)).toBe('rgba(255, 255, 255, 0.5)');
      expect(hexToRGBA('000', 0.25)).toBe('rgba(0, 0, 0, 0.25)');
      expect(hexToRGBA('#0f8', 0.8)).toBe('rgba(0, 255, 136, 0.8)');
    });

    it('supports 8-digit hex using its RGB channels', () => {
      expect(hexToRGBA('#112233ff', 0.4)).toBe('rgba(17, 34, 51, 0.4)');
    });

    it('falls back to black rgba for empty, non-string, or malformed hex', () => {
      expect(hexToRGBA('', 0.3)).toBe('rgba(0, 0, 0, 0.3)');
      expect(hexToRGBA(undefined as unknown as string, 0.5)).toBe(
        'rgba(0, 0, 0, 0.5)',
      );
      expect(hexToRGBA('#zzzzzz', 0.2)).toBe('rgba(0, 0, 0, 0.2)');
      expect(hexToRGBA('#12', 0.7)).toBe('rgba(0, 0, 0, 0.7)');
    });
  });

  describe('withOpacity', () => {
    it('replaces opacity on existing rgba colors', () => {
      expect(withOpacity('rgba(10, 20, 30, 0.9)', 0.25)).toBe(
        'rgba(10, 20, 30, 0.25)',
      );
      expect(withOpacity('rgba(255, 0, 128, 1)', 0.12)).toBe(
        'rgba(255, 0, 128, 0.12)',
      );
    });

    it('converts rgb() strings into rgba() without NaN', () => {
      expect(withOpacity('rgb(10, 20, 30)', 0.5)).toBe('rgba(10, 20, 30, 0.5)');
      expect(withOpacity('rgb(0,0,0)', 0.1)).toBe('rgba(0, 0, 0, 0.1)');
    });

    it('converts 3-digit and 6-digit hex strings', () => {
      expect(withOpacity('#336699', 0.5)).toBe('rgba(51, 102, 153, 0.5)');
      expect(withOpacity('#fff', 0.2)).toBe('rgba(255, 255, 255, 0.2)');
    });

    it('falls back to black rgba for invalid or empty inputs', () => {
      expect(withOpacity('', 0.4)).toBe('rgba(0, 0, 0, 0.4)');
      expect(withOpacity(null as unknown as string, 0.4)).toBe(
        'rgba(0, 0, 0, 0.4)',
      );
      expect(withOpacity('rgba(bad)', 0.4)).toBe('rgba(0, 0, 0, 0.4)');
    });
  });

  describe('isLightColor', () => {
    it('classifies light and dark 6-digit hex colors', () => {
      expect(isLightColor('#FFFFFF')).toBe(true);
      expect(isLightColor('#F0F0F0')).toBe(true);
      expect(isLightColor('#000000')).toBe(false);
      expect(isLightColor('#1A1A2E')).toBe(false);
    });

    it('classifies 3-digit shorthand hex colors accurately', () => {
      expect(isLightColor('#fff')).toBe(true);
      expect(isLightColor('#000')).toBe(false);
    });

    it('classifies bare hex colors without leading # accurately', () => {
      expect(isLightColor('000000')).toBe(false);
      expect(isLightColor('000')).toBe(false);
      expect(isLightColor('FFFFFF')).toBe(true);
      expect(getContrastColor('000000')).toBe('#FFFFFF');
      expect(getContrastColor('000')).toBe('#FFFFFF');
    });

    it('classifies both rgb() and rgba() colors accurately', () => {
      expect(isLightColor('rgb(0, 0, 0)')).toBe(false);
      expect(isLightColor('rgb(255, 255, 255)')).toBe(true);
      expect(isLightColor('rgba(10, 15, 20, 0.8)')).toBe(false);
      expect(isLightColor('rgba(240, 240, 240, 0.5)')).toBe(true);
    });

    it('defaults to true (light) for undefined, empty, or unknown color formats', () => {
      expect(isLightColor('')).toBe(true);
      expect(isLightColor(undefined as unknown as string)).toBe(true);
      expect(isLightColor('hsl(0, 100%, 50%)')).toBe(true);
      expect(isLightColor('rgba(invalid)')).toBe(true);
      expect(isLightColor('#xyz')).toBe(true);
    });
  });

  describe('getContrastColor', () => {
    it('returns dark text on light backgrounds and white text on dark backgrounds', () => {
      expect(getContrastColor('#FFFFFF')).toBe('#000000');
      expect(getContrastColor('#fff')).toBe('#000000');
      expect(getContrastColor('rgb(250, 250, 250)')).toBe('#000000');
      expect(getContrastColor('#000000')).toBe('#FFFFFF');
      expect(getContrastColor('rgb(0, 0, 0)')).toBe('#FFFFFF');
      expect(getContrastColor('rgba(20, 20, 20, 1)')).toBe('#FFFFFF');
    });

    it('defaults to white for empty or non-string backgroundColor', () => {
      expect(getContrastColor('')).toBe('#FFFFFF');
      expect(getContrastColor(undefined as unknown as string)).toBe('#FFFFFF');
    });
  });

  describe('mixColors', () => {
    it('returns the color halfway between two colors', () => {
      expect(mixColors('#000000', '#FFFFFF')).toBe('rgb(128, 128, 128)');
      expect(mixColors('#102030', 'rgb(48, 64, 80)')).toBe('rgb(32, 48, 64)');
    });

    it('keeps the first color when either one is unknown', () => {
      expect(mixColors('#102030', 'blue')).toBe('#102030');
      expect(mixColors('blue', '#102030')).toBe('blue');
    });
  });

  describe('createStateLayer', () => {
    it.each<keyof typeof stateLayerOpacity>([
      'hover',
      'focus',
      'pressed',
      'dragged',
    ])('applies MD3 %s state layer opacity', state => {
      expect(createStateLayer('#112233', state)).toBe(
        `rgba(17, 34, 51, ${stateLayerOpacity[state]})`,
      );
    });
  });
});
