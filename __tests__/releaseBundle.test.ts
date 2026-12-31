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
