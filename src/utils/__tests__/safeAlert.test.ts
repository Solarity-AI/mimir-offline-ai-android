import {Alert, Platform} from 'react-native';

import {safeAlert} from '../safeAlert';

describe('safeAlert', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });

  afterEach(() => {
    Platform.OS = originalOS;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('calls Alert.alert immediately on iOS', () => {
    Platform.OS = 'ios';
    const buttons = [{text: 'OK'}];
    const options = {cancelable: true};

    safeAlert('Title', 'Body', buttons, options);

    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Title', 'Body', buttons, options);
  });

  it('defers Alert.alert by 100ms on Android', () => {
    jest.useFakeTimers();
    Platform.OS = 'android';
    const buttons = [{text: 'Got it'}];

    safeAlert('Android Title', 'Deferred body', buttons);

    expect(Alert.alert).not.toHaveBeenCalled();

    jest.advanceTimersByTime(99);
    expect(Alert.alert).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Android Title',
      'Deferred body',
      buttons,
      undefined,
    );
  });
});
