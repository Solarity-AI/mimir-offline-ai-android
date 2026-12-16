import {getBackendDevicesInfo} from 'llama.rn';

import * as deviceSelection from '../deviceSelection';
import {
  getHexagonDisplayName,
  getHexagonInfo,
  getSoCForHexagonVersion,
  hasSupportedHexagon,
  isHexagonVersionSupported,
  type HexagonVersion,
} from '../hexagonDetection';

const mockGetBackendDevicesInfo = getBackendDevicesInfo as jest.Mock;

const makeDevice = (deviceName?: string, type = 'accel') => ({
  backend: 'HTP',
  type,
  deviceName,
  maxMemorySize: 0,
});

describe('hexagonDetection', () => {
  beforeEach(() => {
    mockGetBackendDevicesInfo.mockReset().mockResolvedValue([]);
  });

  describe('version helpers', () => {
    it.each<[HexagonVersion, string, string]>([
      ['690', 'Snapdragon 855', 'Hexagon 690'],
      ['730', 'Snapdragon 888', 'Hexagon 730'],
      ['750', 'Snapdragon 8 Gen 2', 'Hexagon 750'],
      ['790', 'Snapdragon 8 Gen 3', 'Hexagon 790'],
      ['810', 'Snapdragon 8 Elite', 'Hexagon 810'],
    ])(
      'maps Hexagon %s to primary SoC %s and display name %s',
      (version, expectedSoc, expectedDisplayName) => {
        expect(getSoCForHexagonVersion(version)).toBe(expectedSoc);
        expect(getHexagonDisplayName(version)).toBe(expectedDisplayName);
        expect(isHexagonVersionSupported(version)).toBe(true);
      },
    );

    it('falls back cleanly for an unknown version key', () => {
      const unknown = '999' as HexagonVersion;
      expect(getSoCForHexagonVersion(unknown)).toBe('Unknown');
      expect(getHexagonDisplayName(unknown)).toBe('Hexagon 999');
      expect(isHexagonVersionSupported(unknown)).toBe(false);
    });
  });

  describe('getHexagonInfo', () => {
    it.each<[string, HexagonVersion, string]>([
      ['Qualcomm SM8150', '690', 'Snapdragon 855'],
      ['sm8250', '690', 'Snapdragon 855'],
      ['Snapdragon 8 Gen 1', '730', 'Snapdragon 888'],
      ['SM8550', '750', 'Snapdragon 8 Gen 2'],
      ['SM8650', '790', 'Snapdragon 8 Gen 3'],
      ['Snapdragon 8 Elite (SM8750)', '810', 'Snapdragon 8 Elite'],
    ])(
      'detects Hexagon %s from chipset %s when HTP devices exist',
      async (chipset, expectedVersion, expectedSoc) => {
        mockGetBackendDevicesInfo.mockResolvedValue([
          makeDevice('HTP0'),
          makeDevice('HTP1'),
          makeDevice('Adreno (TM) 840', 'gpu'),
        ]);

        const info = await getHexagonInfo(chipset);

        expect(info).toEqual([
          {
            version: expectedVersion,
            deviceName: 'HTP0, HTP1',
            soc: expectedSoc,
            supported: true,
          },
        ]);
      },
    );

    it('returns an empty list when no HTP devices are reported', async () => {
      mockGetBackendDevicesInfo.mockResolvedValue([
        makeDevice('Adreno (TM) 840', 'gpu'),
        makeDevice(undefined, 'cpu'),
      ]);

      expect(await getHexagonInfo('SM8750')).toEqual([]);
    });

    it('returns an empty list when chipset is omitted or unrecognized', async () => {
      mockGetBackendDevicesInfo.mockResolvedValue([makeDevice('HTP0')]);

      expect(await getHexagonInfo()).toEqual([]);
      expect(await getHexagonInfo('Exynos 2500')).toEqual([]);
    });

    it('returns an empty list and warns when backend discovery throws', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockGetBackendDevicesInfo.mockRejectedValue(new Error('native error'));

      expect(await getHexagonInfo('SM8750')).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it('returns an empty list and warns if getAvailableDevices rejects directly', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const spy = jest
        .spyOn(deviceSelection, 'getAvailableDevices')
        .mockRejectedValueOnce(new Error('device probe failed'));

      expect(await getHexagonInfo('SM8750')).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(
        'Failed to detect Hexagon info:',
        expect.any(Error),
      );

      spy.mockRestore();
      warnSpy.mockRestore();
    });
  });

  describe('hasSupportedHexagon', () => {
    it('returns true when HTP devices and a supported chipset are provided', async () => {
      mockGetBackendDevicesInfo.mockResolvedValue([makeDevice('HTP0')]);

      expect(await hasSupportedHexagon('SM8750')).toBe(true);
    });

    it('returns false when chipset is omitted, unrecognized, or no HTP devices exist', async () => {
      mockGetBackendDevicesInfo.mockResolvedValue([makeDevice('HTP0')]);
      expect(await hasSupportedHexagon()).toBe(false);
      expect(await hasSupportedHexagon('MediaTek Dimensity 9400')).toBe(false);

      mockGetBackendDevicesInfo.mockResolvedValue([]);
      expect(await hasSupportedHexagon('SM8750')).toBe(false);
    });
  });
});
