import React from 'react';
import {Alert, Linking, Platform} from 'react-native';
import {
  render as baseRender,
  fireEvent,
  act,
} from '../../../../jest/test-utils';
import {AboutScreen} from '../AboutScreen';
import {l10n} from '../../../locales';

const render = (ui: React.ReactElement, options: any = {}) =>
  baseRender(ui, {withBottomSheetProvider: true, ...options});

// Mock DeviceInfo
jest.mock('react-native-device-info', () => ({
  getVersion: jest.fn().mockReturnValue('1.0.0'),
  getBuildNumber: jest.fn().mockReturnValue('100'),
}));

// Mock Clipboard
jest.mock('@react-native-clipboard/clipboard', () => ({
  setString: jest.fn(),
}));

// Mock Linking - need to spy on the actual Linking object
const mockOpenURL = jest.fn().mockImplementation(() => Promise.resolve());
jest.spyOn(Linking, 'openURL').mockImplementation(mockOpenURL);

jest.spyOn(Alert, 'alert');

describe('AboutScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders correctly', () => {
    const {getByText} = render(<AboutScreen />);

    expect(getByText('Mimir · Offline AI')).toBeTruthy();
    expect(getByText(l10n.en.about.upstreamCredit)).toBeTruthy();
    expect(getByText('v1.0.0 (100)')).toBeTruthy();
    expect(getByText(l10n.en.about.supportProject)).toBeTruthy();
    expect(getByText(l10n.en.about.githubButton)).toBeTruthy();
  });

  it('copies version to clipboard when version button is pressed', () => {
    const {getByText} = render(<AboutScreen />);

    fireEvent.press(getByText('v1.0.0 (100)'));

    expect(Alert.alert).toHaveBeenCalledWith(
      l10n.en.about.versionCopiedTitle,
      l10n.en.about.versionCopiedDescription,
    );
  });

  it('opens the bundled open-source notices in a sheet without a network link', () => {
    const {getByTestId, getByText} = render(<AboutScreen />);

    fireEvent.press(getByTestId('about-open-source-notices'));

    expect(getByTestId('about-open-source-notices-sheet')).toBeTruthy();
    expect(getByText(l10n.en.about.phononNoticesCredit)).toBeTruthy();
    expect(getByText(/^## Licenses used/)).toBeTruthy();
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('gives each legal link a 44pt tap target with its role', () => {
    const {getByRole} = render(<AboutScreen />);

    const privacy = getByRole('link', {name: l10n.en.about.privacyPolicy});
    const terms = getByRole('link', {name: l10n.en.about.termsOfService});
    const notices = getByRole('button', {
      name: l10n.en.about.openSourceNotices,
    });
    for (const target of [privacy, terms, notices]) {
      expect(target).toHaveStyle({minHeight: 44});
    }

    fireEvent.press(privacy);
    fireEvent.press(terms);
    expect(Linking.openURL).toHaveBeenCalledWith(
      'https://pocketpal.dev/privacy-policy',
    );
    expect(Linking.openURL).toHaveBeenCalledWith('https://pocketpal.dev/terms');
    expect(notices.props.testID).toBe('about-open-source-notices');
  });

  it('hides the separator before a legal link that wraps to the next line', () => {
    const {getByTestId, getAllByText} = render(<AboutScreen />);
    const layoutAt = (i: number, y: number) =>
      fireEvent(getByTestId(`about-legal-item-${i}`), 'layout', {
        nativeEvent: {layout: {x: 0, y, width: 100, height: 16}},
      });

    act(() => {
      layoutAt(0, 0);
      layoutAt(1, 0);
      layoutAt(2, 20);
    });

    const [first, second] = getAllByText('·', {
      includeHiddenElements: true,
    });
    expect(first).not.toHaveStyle({opacity: 0});
    expect(second).toHaveStyle({opacity: 0});
  });

  it('opens GitHub URL when GitHub button is pressed', () => {
    const {getByText} = render(<AboutScreen />);

    fireEvent.press(getByText('Star on GitHub'));

    expect(Linking.openURL).toHaveBeenCalledWith(
      'https://github.com/a-ghorbani/pocketpal-ai',
    );
  });

  describe.each(['android', 'ios'] as const)('on %s', os => {
    const originalOS = Platform.OS;

    beforeEach(() => {
      Platform.OS = os;
    });

    afterEach(() => {
      Platform.OS = originalOS;
    });

    it('shows no sponsorship option or feedback upload', () => {
      const {queryByText, getByText} = render(<AboutScreen />);

      expect(queryByText('Become a Sponsor')).toBeNull();
      expect(queryByText('or')).toBeNull();
      expect(getByText(l10n.en.about.githubButton)).toBeTruthy();
      expect(queryByText(l10n.en.about.orBy)).toBeNull();
      expect(queryByText(l10n.en.feedback.shareThoughtsButton)).toBeNull();
    });
  });
});
