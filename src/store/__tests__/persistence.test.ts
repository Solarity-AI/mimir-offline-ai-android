import AsyncStorage from '@react-native-async-storage/async-storage';
import {isHydrated} from 'mobx-persist-store';
import {waitFor} from '@testing-library/react-native';

import {UIStore} from '../UIStore';

// Every other test replaces mobx-persist-store with a mock, so none of them
// sees whether saved settings survive with the installed MobX. This one uses
// the real library.
jest.mock('mobx-persist-store', () =>
  jest.requireActual('../../../node_modules/mobx-persist-store'),
);
jest.mock('@react-native-async-storage/async-storage', () => {
  const saved = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: async (key: string) => saved.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        saved.set(key, value);
      },
      removeItem: async (key: string) => {
        saved.delete(key);
      },
      clear: async () => saved.clear(),
    },
  };
});

const savedSettings = async () =>
  JSON.parse((await AsyncStorage.getItem('UIStore')) ?? '{}');

const startApp = async () => {
  const store = new UIStore();
  await waitFor(() => expect(isHydrated(store)).toBe(true));
  return store;
};

describe('settings saved on the phone', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('reads the settings an earlier start saved', async () => {
    await AsyncStorage.setItem(
      'UIStore',
      JSON.stringify({
        colorScheme: 'dark',
        hasCompletedOnboarding: true,
        toolCompatWarnedModels: ['model-a'],
      }),
    );

    const store = await startApp();

    expect(store.colorScheme).toBe('dark');
    expect(store.hasCompletedOnboarding).toBe(true);
    expect(store.hasWarnedToolCompat('model-a')).toBe(true);
  });

  it('saves a changed value, a list entry and a nested value for the next start', async () => {
    const store = await startApp();

    store.setColorScheme('dark');
    store.markToolCompatWarned('model-b');
    store.setValue('modelsScreen', 'filters', ['downloaded']);

    await waitFor(async () =>
      expect(await savedSettings()).toMatchObject({
        colorScheme: 'dark',
        toolCompatWarnedModels: ['model-b'],
        pageStates: {modelsScreen: {filters: ['downloaded']}},
      }),
    );

    const next = await startApp();
    expect(next.colorScheme).toBe('dark');
    expect(next.hasWarnedToolCompat('model-b')).toBe(true);
    expect(next.pageStates.modelsScreen.filters).toEqual(['downloaded']);
  });
});
