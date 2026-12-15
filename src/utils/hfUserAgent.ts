import DeviceInfo from 'react-native-device-info';

/**
 * User-Agent for outbound Hugging Face requests (API + model downloads).
 * The `(com.solarityai.mimir)` token is a fixed attribution key on both platforms.
 */
export const hfUserAgent = (): string =>
  `Mimir/${DeviceInfo.getVersion()} (com.solarityai.mimir)`;
