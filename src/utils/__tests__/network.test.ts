import axios from 'axios';
import {checkConnectivity, isLocalHost} from '../network';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('network utilities', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('checkConnectivity', () => {
    it('should return true when network is available', async () => {
      mockedAxios.head.mockResolvedValueOnce({status: 200});

      const result = await checkConnectivity();

      expect(result).toBe(true);
      expect(mockedAxios.head).toHaveBeenCalledWith('https://www.google.com', {
        timeout: 5000,
      });
    });

    it('should return false when network is unavailable', async () => {
      mockedAxios.head.mockRejectedValueOnce(new Error('Network error'));

      const result = await checkConnectivity();

      expect(result).toBe(false);
    });

    it('should use custom timeout when provided', async () => {
      mockedAxios.head.mockResolvedValueOnce({status: 200});

      await checkConnectivity(3000);

      expect(mockedAxios.head).toHaveBeenCalledWith('https://www.google.com', {
        timeout: 3000,
      });
    });

    it('should return false on timeout', async () => {
      mockedAxios.head.mockRejectedValueOnce({code: 'ECONNABORTED'});

      const result = await checkConnectivity(1000);

      expect(result).toBe(false);
    });
  });

  describe('isLocalHost', () => {
    it.each([
      'http://localhost:8080',
      'http://LOCALHOST:8080',
      'http://127.0.0.1:8080',
      'http://127.255.255.254:1234',
      'http://10.0.0.1:8080',
      'http://10.255.255.255/v1',
      'http://192.168.0.1:1234',
      'http://192.168.255.254:8080',
      'http://172.16.0.1:8080',
      'http://172.31.255.254:8080',
      'http://[::1]:8080',
      'http://[0:0:0:0:0:0:0:1]:8080',
    ])('returns true for local/LAN address %s', url => {
      expect(isLocalHost(url)).toBe(true);
    });

    it.each([
      'http://10.example.com',
      'http://127.example.com',
      'http://192.168.example.com',
      'http://172.16.example.com',
      'http://10.0.0.1.example.com',
      'http://localhost.example.com',
      'http://10.0.0.999',
      'http://192.168.1.256',
      'http://172.15.0.1:8080',
      'http://172.32.0.1:8080',
      'http://8.8.8.8:8080',
      'https://api.openai.com/v1',
      '',
      'not-a-url',
    ])('returns false for non-local or malformed address %s', url => {
      expect(isLocalHost(url)).toBe(false);
    });
  });
});
