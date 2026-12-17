describe('DeepLinkService', () => {
  let mockAddListener: jest.Mock;
  let mockRemove: jest.Mock;
  let mockGetInitialURL: jest.Mock;
  let emitDeepLink: ((params: any) => void) | undefined;

  const loadService = (opts: {os: 'ios' | 'android'; hasModule: boolean}) => {
    jest.resetModules();
    emitDeepLink = undefined;
    mockRemove = jest.fn();
    mockGetInitialURL = jest.fn().mockResolvedValue(null);
    mockAddListener = jest.fn((_event: string, cb: (params: any) => void) => {
      emitDeepLink = cb;
      return {remove: mockRemove};
    });

    jest.doMock('react-native', () => ({
      Platform: {OS: opts.os},
      NativeModules: opts.hasModule
        ? {DeepLinkModule: {getInitialURL: mockGetInitialURL}}
        : {},
      NativeEventEmitter: jest.fn().mockImplementation(() => ({
        addListener: mockAddListener,
      })),
    }));

    return require('../DeepLinkService')
      .deepLinkService as typeof import('../DeepLinkService').deepLinkService;
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is a safe no-op on Android or when DeepLinkModule is unavailable', () => {
    const androidService = loadService({os: 'android', hasModule: true});
    const handler = jest.fn();
    const unsubscribe = androidService.addListener(handler);
    androidService.initialize();
    androidService.cleanup();
    unsubscribe();

    expect(mockAddListener).not.toHaveBeenCalled();
    expect(mockGetInitialURL).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();

    const noModuleService = loadService({os: 'ios', hasModule: false});
    noModuleService.initialize();
    expect(mockAddListener).not.toHaveBeenCalled();
  });

  it('subscribes on iOS, delivers events, isolates throwing listeners, and cleans up duplicates', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const service = loadService({os: 'ios', hasModule: true});
    const goodHandler = jest.fn();
    const throwingHandler = jest.fn(() => {
      throw new Error('listener boom');
    });

    const removeThrowing = service.addListener(throwingHandler);
    service.addListener(goodHandler);

    service.initialize();
    expect(mockAddListener).toHaveBeenCalledTimes(1);
    expect(mockAddListener).toHaveBeenCalledWith(
      'onDeepLink',
      expect.any(Function),
    );

    const payload = {
      url: 'pocketpal://chat?palId=p1',
      scheme: 'pocketpal',
      host: 'chat',
      queryParams: {palId: 'p1'},
    };
    emitDeepLink?.(payload);

    expect(throwingHandler).toHaveBeenCalledWith(payload);
    expect(goodHandler).toHaveBeenCalledWith(payload);
    expect(errSpy).toHaveBeenCalledWith(
      'Error in deep link handler:',
      expect.any(Error),
    );

    // Re-initializing removes the prior subscription before adding a new one.
    removeThrowing();
    service.initialize();
    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockAddListener).toHaveBeenCalledTimes(2);

    service.cleanup();
    expect(mockRemove).toHaveBeenCalledTimes(2);

    // After cleanup, registered listeners are cleared.
    goodHandler.mockClear();
    emitDeepLink?.(payload);
    expect(goodHandler).not.toHaveBeenCalled();

    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('parses initial URL with query parameters on initialize', async () => {
    const service = loadService({os: 'ios', hasModule: true});
    mockGetInitialURL.mockResolvedValue(
      'pocketpal://chat?palId=pal-42&palName=Lookie&message=hello%20world',
    );
    const handler = jest.fn();
    service.addListener(handler);

    service.initialize();
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(handler).toHaveBeenCalledWith({
      url: 'pocketpal://chat?palId=pal-42&palName=Lookie&message=hello%20world',
      scheme: 'pocketpal',
      host: 'chat',
      queryParams: {
        palId: 'pal-42',
        palName: 'Lookie',
        message: 'hello world',
      },
    });
  });

  it('logs and skips notification when initial URL is invalid or getInitialURL rejects', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const service = loadService({os: 'ios', hasModule: true});
    const handler = jest.fn();
    service.addListener(handler);

    mockGetInitialURL.mockResolvedValueOnce('not a valid url');
    service.initialize();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(handler).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(
      'Error parsing URL:',
      expect.objectContaining({message: expect.any(String)}),
    );

    mockGetInitialURL.mockRejectedValueOnce(new Error('native bridge failure'));
    service.initialize();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(handler).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(
      'Error getting initial URL:',
      expect.any(Error),
    );

    errSpy.mockRestore();
  });

  it('buffers cold-launch deep links emitted before addListener and flushes them on subscribe', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const service = loadService({os: 'ios', hasModule: true});
    const payload = {
      url: 'pocketpal://hub/run?repo_id=a/b',
      scheme: 'pocketpal',
      host: 'hub',
      queryParams: {repo_id: 'a/b'},
    };
    mockAddListener.mockImplementationOnce((_event: string, cb: any) => {
      cb(payload);
      return {remove: mockRemove};
    });
    mockGetInitialURL.mockResolvedValueOnce(null);

    // initialize() runs before addListener()
    service.initialize();
    const handler = jest.fn();
    service.addListener(handler);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(payload);
    logSpy.mockRestore();
  });
});
