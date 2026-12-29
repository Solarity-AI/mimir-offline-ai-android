import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import Hardware from '../../specs/NativeHardwareInfo';
import {
  checkGpuSupport,
  getChipsetInfo,
  getCpuCoreCount,
  getGpuInfo,
  isHighEndDevice,
} from '../deviceCapabilities';

const originalPlatform = Platform.OS;

describe('Android capability probes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'android';
  });

  afterEach(() => {
    Platform.OS = originalPlatform;
  });

  it('avoids native acceleration probes on an emulator', async () => {
    (DeviceInfo.isEmulator as jest.Mock).mockResolvedValueOnce(true);
    await expect(checkGpuSupport()).resolves.toMatchObject({
      isSupported: false,
      reason: 'simulator',
    });
    expect(Hardware.getGPUInfo).not.toHaveBeenCalled();
    expect(Hardware.getCPUInfo).not.toHaveBeenCalled();
  });

  it.each(['throws', 'rejects'])(
    'returns unknown if the emulator query %s during startup',
    async failure => {
      const error = new Error('device info unavailable');
      (DeviceInfo.isEmulator as jest.Mock).mockImplementationOnce(() => {
        if (failure === 'throws') {
          throw error;
        }
        return Promise.reject(error);
      });
      await expect(checkGpuSupport()).resolves.toEqual({
        isSupported: false,
        reason: 'unknown',
      });
      expect(Hardware.getGPUInfo).not.toHaveBeenCalled();
      expect(Hardware.getCPUInfo).not.toHaveBeenCalled();
    },
  );

  it.each([
    [true, true, true, undefined],
    [false, true, true, 'no_adreno'],
    [true, false, true, 'missing_cpu_features'],
    [true, true, false, 'missing_cpu_features'],
    [true, undefined, undefined, 'missing_cpu_features'],
  ] as const)(
    'checks Adreno=%s, i8mm=%s, dot product=%s',
    async (hasAdreno, hasI8mm, hasDotProd, reason) => {
      (Hardware.getGPUInfo as jest.Mock).mockResolvedValueOnce({hasAdreno});
      (Hardware.getCPUInfo as jest.Mock).mockResolvedValueOnce({
        cores: 8,
        hasI8mm,
        hasDotProd,
      });
      await expect(checkGpuSupport()).resolves.toMatchObject({
        isSupported: reason === undefined,
        reason,
      });
    },
  );

  it.each(['getCPUInfo', 'getGPUInfo'] as const)(
    'fails closed when %s rejects',
    async method => {
      (Hardware[method] as jest.Mock).mockRejectedValueOnce(
        new Error('native read unavailable'),
      );
      await expect(checkGpuSupport()).resolves.toEqual({
        isSupported: false,
        reason: 'unknown',
      });
    },
  );

  it('keeps the CPU fallback and omits unavailable hardware details', async () => {
    (Hardware.getCPUInfo as jest.Mock).mockResolvedValueOnce(null);
    (Hardware.getGPUInfo as jest.Mock).mockRejectedValueOnce(new Error('GPU'));
    (Hardware.getChipset as jest.Mock).mockRejectedValueOnce(
      new Error('chipset'),
    );
    await expect(getCpuCoreCount()).resolves.toBe(4);
    await expect(getGpuInfo()).resolves.toBeNull();
    await expect(getChipsetInfo()).resolves.toBeNull();
  });

  it.each([
    [5_500_000_000, 6, true],
    [5_499_999_999, 6, false],
    [8_000_000_000, 4, false],
  ] as const)(
    'checks both memory (%s bytes) and cores (%s) for multimodal use',
    async (memory, cores, expected) => {
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValueOnce(memory);
      (Hardware.getCPUInfo as jest.Mock).mockResolvedValueOnce({cores});
      await expect(isHighEndDevice()).resolves.toBe(expected);
    },
  );

  it('does not recommend multimodal use when memory is unavailable', async () => {
    (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(
      new Error('memory unavailable'),
    );
    await expect(isHighEndDevice()).resolves.toBe(false);
  });
});
