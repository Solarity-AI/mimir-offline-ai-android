// The dev tools screen must load in a debug build only. A static import loads
// it, and bundles it, in a release build too.

const loadsDevTools = (dev: boolean): boolean => {
  const g = global as any;
  const savedDev = g.__DEV__;
  let loaded = false;
  g.__DEV__ = dev;
  try {
    jest.isolateModules(() => {
      jest.doMock('../src/screens/DevToolsScreen', () => {
        loaded = true;
        return {DevToolsScreen: () => null};
      });
      require('../App');
    });
  } finally {
    g.__DEV__ = savedDev;
    jest.dontMock('../src/screens/DevToolsScreen');
  }
  return loaded;
};

it('does not load the dev tools screen in a release build', () => {
  expect(loadsDevTools(false)).toBe(false);
});

it('loads the dev tools screen in a debug build', () => {
  expect(loadsDevTools(true)).toBe(true);
});

// The automation folder exists for E2E builds only (#715).
const loadsAutomation = (e2e: boolean, entry: () => void): boolean => {
  const g = global as any;
  const savedE2e = g.__E2E__;
  let loaded = false;
  const markLoaded = () => {
    loaded = true;
    return {
      AutomationBridge: () => null,
      BenchmarkRunnerScreen: () => null,
      isBenchmarkRunnerUrl: () => false,
      parseBenchmarkAutostart: () => false,
    };
  };
  g.__E2E__ = e2e;
  try {
    jest.isolateModules(() => {
      jest.doMock('../src/__automation__', markLoaded);
      jest.doMock('../src/__automation__/benchmarkRoute', markLoaded);
      entry();
    });
  } finally {
    g.__E2E__ = savedE2e;
    jest.dontMock('../src/__automation__');
    jest.dontMock('../src/__automation__/benchmarkRoute');
  }
  return loaded;
};

it('does not load the automation folder with the app in a release build', () => {
  expect(loadsAutomation(false, () => require('../App'))).toBe(false);
});

it('loads the automation folder with the app in an E2E build', () => {
  expect(loadsAutomation(true, () => require('../App'))).toBe(true);
});

it('does not load the benchmark route with the deep link hook in a release build', () => {
  expect(
    loadsAutomation(false, () => require('../src/hooks/useDeepLinking')),
  ).toBe(false);
});
