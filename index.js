/**
 * @format
 */

// Hermes/React Native ship no URL; it must exist before the app graph loads.
import 'react-native-url-polyfill/auto';

import {AppRegistry, LogBox} from 'react-native';

// Silence LogBox in E2E builds so the in-app warning toast doesn't cover
// chat-bottom controls Appium needs. Left active otherwise so warnings
// surface during development.
if (__E2E__) {
  LogBox.ignoreAllLogs(true);
}

import App from './App';
import {name as appName} from './app.json';

AppRegistry.registerComponent(appName, () => App);

// adb-only background proof run (#122): started only by BackgroundProofService,
// which only the adb shell may start.
AppRegistry.registerHeadlessTask('MimirBackgroundProof', () => data => {
  if (__E2E__ && data?.model === 'mimir-long-answer') {
    return require('./src/__automation__/longAnswer').runHeadless(data.prompt);
  }
  if (__E2E__ && data?.model === 'mimir-catalog-check') {
    return require('./src/__automation__/catalogCheck').runHeadless(
      data.prompt,
    );
  }
  return require('./src/services/backgroundProof').runBackgroundProof(data);
});
