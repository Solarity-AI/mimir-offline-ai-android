import {Platform} from 'react-native';
import {getBackendDevicesInfo} from 'llama.rn';

import {
  detectQuantizationType,
  getDefaultDeviceConfig,
  getDeviceOptions,
  getRecommendedDeviceId,
  isGpuAvailable,
  isHexagonAvailable,
  resolveDeviceSelection,
  validateModelQuantizationForDevice,
  type DeviceOption,
} from '../deviceSelection';

const discover = getBackendDevicesInfo as jest.Mock;
const device = (deviceName: string) => ({
  backend: 'HTP',
  type: 'accel',
  deviceName,
  maxMemorySize: 0,
});

describe('Hexagon device selection', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    discover.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it.each([
    [['HTP0', 'HTP1', 'HTP2', 'HTP3', 'HTP4', 'HTP5'], 'HTP0'],
    [['HTP3'], 'HTP3'],
    [['HTP2', 'HTP0'], 'HTP2'],
    [['', 'HTP*', 'HTP?', 'HTP3'], 'HTP3'],
  ])(
    'selects the first exact runtime name from %j',
    async (names, expected) => {
      const devices = (names as string[]).map(device);
      discover.mockResolvedValue(devices);
      const option = (await getDeviceOptions()).find(o => o.id === 'hexagon');
      expect(option).toMatchObject({
        devices: [expected],
        deviceInfo: devices.find(d => d.deviceName === expected),
        n_gpu_layers: 99,
        default_flash_attn_type: 'off',
        valid_flash_attn_types: ['off'],
        experimental: true,
      });
      expect(
        await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 37}),
      ).toEqual({devices: [expected], n_gpu_layers: 37});
    },
  );

  it.each([undefined, [], [device('HTP*')], [{deviceName: undefined}]])(
    'keeps CPU available when discovery returns %j',
    async devices => {
      discover.mockResolvedValue(devices);
      expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
      expect(
        await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 99}),
      ).toEqual({devices: ['CPU'], n_gpu_layers: 0});
    },
  );

  it('falls back to CPU after discovery rejects', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    discover.mockRejectedValue(new Error('Discovery failed'));
    expect((await getDeviceOptions()).map(o => o.id)).toEqual(['cpu']);
    expect(
      await resolveDeviceSelection({devices: ['HTP*'], n_gpu_layers: 99}),
    ).toEqual({devices: ['CPU'], n_gpu_layers: 0});
    warning.mockRestore();
  });

  it.each([{devices: undefined}, {devices: []}, {devices: ['CPU']}])(
    'resolves Android CPU selection $devices without inherited GPU offloading',
    async ({devices}) => {
      const selection = {devices, n_gpu_layers: 99};
      expect(await resolveDeviceSelection(selection)).toEqual({
        devices: ['CPU'],
        n_gpu_layers: 0,
      });
      expect(selection).toEqual({devices, n_gpu_layers: 99});
      expect(discover).not.toHaveBeenCalled();
    },
  );

  it('preserves an OpenCL selection without discovery', async () => {
    const selection = {devices: ['Adreno (TM) 840'], n_gpu_layers: 23};
    expect(await resolveDeviceSelection(selection)).toEqual(selection);
    expect(discover).not.toHaveBeenCalled();
  });

  it('preserves iOS options and skips HTP resolution', async () => {
    Platform.OS = 'ios';
    const selection = {devices: ['HTP*'], n_gpu_layers: 23};
    expect(await resolveDeviceSelection(selection)).toEqual(selection);
    expect((await getDeviceOptions()).map(o => o.devices)).toEqual([
      undefined,
      ['Metal'],
      ['CPU'],
    ]);
    expect(discover).not.toHaveBeenCalled();
  });

  it.each([{devices: undefined}, {devices: []}, {devices: ['CPU']}])(
    'preserves iOS selection $devices',
    async ({devices}) => {
      Platform.OS = 'ios';
      const selection = {devices, n_gpu_layers: 99};
      expect(await resolveDeviceSelection(selection)).toEqual(selection);
      expect(discover).not.toHaveBeenCalled();
    },
  );

  it('preserves the discovered OpenCL option', async () => {
    discover.mockResolvedValue([
      {...device('Adreno (TM) 840'), type: 'gpu', backend: 'OpenCL'},
    ]);
    expect((await getDeviceOptions()).find(o => o.id === 'gpu')).toMatchObject({
      devices: ['Adreno (TM) 840'],
      n_gpu_layers: 99,
      valid_flash_attn_types: ['off'],
    });
  });

  describe('quantization detection and validation', () => {
    const gpuOption: DeviceOption = {
      id: 'gpu',
      label: 'GPU',
      description: 'OpenCL',
      devices: ['Adreno'],
      n_gpu_layers: 99,
      default_flash_attn_type: 'off',
      valid_flash_attn_types: ['off'],
      platform: 'both',
    };
    const autoGpuOption: DeviceOption = {
      ...gpuOption,
      id: 'auto',
    };
    const cpuOption: DeviceOption = {
      ...gpuOption,
      id: 'cpu',
      devices: ['CPU'],
      n_gpu_layers: 0,
    };

    it('detects known GGUF quantization patterns and returns null for unknown names', () => {
      expect(detectQuantizationType('Llama-3.2-3B-Q4_K_M.gguf')).toBe('q4_k_m');
      expect(detectQuantizationType('model-Q6_K.gguf')).toBe('q6_k');
      expect(detectQuantizationType('model-IQ4_NL.gguf')).toBe('iq4_nl');
      expect(detectQuantizationType('custom-model.gguf')).toBeNull();
      expect(detectQuantizationType('Llama-3.2-3B-BF16-Q4_0.gguf')).toBe(
        'q4_0',
      );
      expect(detectQuantizationType('model-BF16.gguf')).toBeNull();
      expect(detectQuantizationType('model-F16.gguf')).toBe('f16');
    });

    it('validates OpenCL quantization on Android and allows all quantizations on iOS or CPU', () => {
      expect(
        validateModelQuantizationForDevice('unknown.gguf', gpuOption),
      ).toEqual({valid: true});

      Platform.OS = 'ios';
      expect(
        validateModelQuantizationForDevice('model-Q4_K_M.gguf', gpuOption),
      ).toEqual({valid: true});

      Platform.OS = 'android';
      expect(
        validateModelQuantizationForDevice('model-Q4_0.gguf', gpuOption),
      ).toEqual({valid: true});
      expect(
        validateModelQuantizationForDevice('model-Q6_K.gguf', autoGpuOption),
      ).toEqual({valid: true});
      expect(
        validateModelQuantizationForDevice('model-Q4_K_M.gguf', cpuOption),
      ).toEqual({valid: true});

      const warned = validateModelQuantizationForDevice(
        'model-Q4_K_M.gguf',
        gpuOption,
      );
      expect(warned.valid).toBe(false);
      expect(warned.warning).toContain('Q4_K_M');
      expect(warned.recommendation).toContain('Q4_0 or Q6_K');

      const warnedAuto = validateModelQuantizationForDevice(
        'model-Q8_0.gguf',
        autoGpuOption,
      );
      expect(warnedAuto.valid).toBe(false);
    });
  });

  describe('defaults, availability helpers, and recommended device ID', () => {
    it('returns platform-specific default device configs and recommended IDs', async () => {
      Platform.OS = 'ios';
      expect(getDefaultDeviceConfig()).toEqual({
        devices: undefined,
        n_gpu_layers: 99,
        default_flash_attn_type: 'auto',
      });
      await expect(getRecommendedDeviceId()).resolves.toBe('auto');

      Platform.OS = 'android';
      expect(getDefaultDeviceConfig()).toEqual({
        devices: ['CPU'],
        n_gpu_layers: 0,
        default_flash_attn_type: 'off',
      });
      await expect(getRecommendedDeviceId()).resolves.toBe('cpu');
    });

    it('detects Hexagon and GPU availability from backend discovery', async () => {
      discover.mockResolvedValueOnce([device('HTP0')]);
      await expect(isHexagonAvailable()).resolves.toBe(true);

      discover.mockResolvedValueOnce([device('HTP*')]);
      await expect(isHexagonAvailable()).resolves.toBe(false);

      discover.mockResolvedValueOnce([device('CPU')]);
      await expect(isHexagonAvailable()).resolves.toBe(false);

      discover.mockResolvedValueOnce([
        {...device('Adreno 830'), type: 'gpu', backend: 'OpenCL'},
      ]);
      await expect(isGpuAvailable()).resolves.toBe(true);

      discover.mockResolvedValueOnce([device('HTP0')]);
      await expect(isGpuAvailable()).resolves.toBe(false);
    });
  });
});
