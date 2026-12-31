import React from 'react';
import {Alert, Text} from 'react-native';
import {
  createDrawerNavigator,
  type DrawerContentComponentProps,
} from '@react-navigation/drawer';
import DeviceInfo from 'react-native-device-info';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {chatSessionStore} from '../../../store';
import {SimpleHistory} from '../History';

const Drawer = createDrawerNavigator();
const Chat = () => <Text>Current conversation</Text>;
const Models = () => <Text>Local models</Text>;
const Documents = () => <Text>Imported files</Text>;
const Settings = () => <Text>App preferences</Text>;

let navigation: DrawerContentComponentProps['navigation'];

function renderDrawer() {
  return render(
    <Drawer.Navigator
      initialRouteName="Models"
      defaultStatus="open"
      drawerContent={props => {
        navigation = props.navigation;
        return <SimpleHistory {...props} />;
      }}>
      <Drawer.Screen name="Chat" component={Chat} />
      <Drawer.Screen name="Models" component={Models} />
      <Drawer.Screen name="Documents" component={Documents} />
      <Drawer.Screen name="Settings" component={Settings} />
    </Drawer.Navigator>,
    {withSafeArea: true, withNavigation: true},
  );
}

const originalSessions = chatSessionStore.sessions;
beforeEach(() => {
  chatSessionStore.sessions = [
    {
      ...originalSessions[0],
      id: 'tide',
      title: 'Coastal tides',
      date: '2026-01-01',
    },
    {
      ...originalSessions[1],
      id: 'rain',
      title: 'Rain garden',
      date: '2026-02-01',
    },
  ];
});

afterEach(() => {
  chatSessionStore.sessions = originalSessions;
  jest.restoreAllMocks();
});

it('shows the installed version and the package update time in local 24-hour form', () => {
  const lastUpdate = new Date(2026, 11, 17, 21, 4).getTime();
  jest.spyOn(DeviceInfo, 'getVersion').mockReturnValue('0.1.0-mvp.12');
  jest.spyOn(DeviceInfo, 'getLastUpdateTimeSync').mockReturnValue(lastUpdate);
  const view = renderDrawer();
  expect(view.getByText('Mimir')).toBeTruthy();
  for (const label of ['v0.1.0-mvp.12', 'installed 2026-12-17 21:04']) {
    const line = view.getByText(label);
    expect(line.props.numberOfLines).toBe(1);
    expect(line.props.adjustsFontSizeToFit).toBe(true);
  }
});

it('omits an unavailable update time instead of showing an epoch date', () => {
  jest.spyOn(DeviceInfo, 'getLastUpdateTimeSync').mockReturnValue(-1);
  const view = renderDrawer();
  expect(view.queryByText(/^installed /)).toBeNull();
});

it('lists newest chats first and filters titles without losing the full history', async () => {
  const view = renderDrawer();
  expect(
    view
      .getAllByLabelText(/^Manage /)
      .map(node => node.props.accessibilityLabel),
  ).toEqual(['Manage Rain garden', 'Manage Coastal tides']);
  fireEvent.changeText(view.getByLabelText('Search chats'), ' TIDE ');
  expect(view.getByText('Coastal tides')).toBeTruthy();
  expect(view.queryByText('Rain garden')).toBeNull();
  // The capital İ of a Turkish keyboard is an i too.
  fireEvent.changeText(view.getByLabelText('Search chats'), 'TİDE');
  expect(view.getByText('Coastal tides')).toBeTruthy();
  fireEvent.changeText(view.getByLabelText('Search chats'), 'missing');
  expect(await view.findByText('No chats found')).toBeTruthy();
  fireEvent.changeText(view.getByLabelText('Search chats'), '');
  expect(view.getByText('Rain garden')).toBeTruthy();
});

it('switches to the selected conversation from Models', async () => {
  const view = renderDrawer();
  fireEvent.press(view.getByLabelText('Coastal tides'));
  await waitFor(() =>
    expect(view.getByText('Current conversation')).toBeTruthy(),
  );
  expect(chatSessionStore.setActiveSession).toHaveBeenCalledWith('tide');
});

it('exposes Models, Documents and Settings as its only destinations', async () => {
  const view = renderDrawer();
  for (const label of [
    'Benchmark',
    'Pals',
    'Advanced',
    'About',
    'Sign in',
    'Feedback',
  ]) {
    expect(view.queryByText(label)).toBeNull();
  }
  fireEvent.press(view.getByTestId('drawer-item-documents'));
  await waitFor(() => expect(view.getByText('Imported files')).toBeTruthy());
  fireEvent.press(view.getByText('Settings'));
  await waitFor(() => expect(view.getByText('App preferences')).toBeTruthy());
});

it('confirms before deleting the selected conversation', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = renderDrawer();
  fireEvent.press(view.getByLabelText('Manage Rain garden'));
  act(() =>
    alert.mock.calls[0][2]
      ?.find(choice => choice.text === 'Delete')
      ?.onPress?.(),
  );
  expect(chatSessionStore.deleteSession).not.toHaveBeenCalled();
  expect(alert.mock.calls[1][1]).toContain('Rain garden');
  await act(async () =>
    alert.mock.calls[1][2]
      ?.find(choice => choice.text === 'Delete')
      ?.onPress?.(),
  );
  expect(chatSessionStore.deleteSession).toHaveBeenCalledWith('rain');
});

describe('pinned chats', () => {
  const pinTides = () => {
    chatSessionStore.sessions = chatSessionStore.sessions.map(session => ({
      ...session,
      pinned: session.id === 'tide',
    }));
  };

  it('lists a pinned chat above newer ones and marks it', () => {
    pinTides();
    const view = renderDrawer();
    expect(
      view
        .getAllByLabelText(/^Manage /)
        .map(node => node.props.accessibilityLabel),
    ).toEqual(['Manage Coastal tides', 'Manage Rain garden']);
    expect(view.getByTestId('history-pinned-tide')).toBeTruthy();
    expect(view.queryByTestId('history-pinned-rain')).toBeNull();
    expect(view.getByLabelText('Coastal tides, Pinned')).toBeTruthy();
    expect(view.getByLabelText('Rain garden')).toBeTruthy();
  });

  it.each([
    ['Pin', 'Rain garden', 'rain'],
    ['Unpin', 'Coastal tides', 'tide'],
  ])('offers %s for %s', async (action, title, id) => {
    pinTides();
    const toggle = jest.mocked(chatSessionStore.togglePinSession);
    toggle.mockClear();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText(`Manage ${title}`));
    const [, , choices, options] = alert.mock.calls[0];
    // Android drops every button after the 3rd.
    expect(choices?.map(choice => choice.text)).toEqual([
      action,
      'Rename',
      'Delete',
    ]);
    expect(options?.cancelable).toBe(true);
    await act(async () => choices?.[0].onPress?.());
    expect(toggle.mock.calls).toEqual([[id]]);
  });
});

it('renames the selected conversation without opening it', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = renderDrawer();
  fireEvent.press(view.getByLabelText('Manage Coastal tides'));
  act(() =>
    alert.mock.calls[0][2]
      ?.find(choice => choice.text === 'Rename')
      ?.onPress?.(),
  );
  const input = view.getByDisplayValue('Coastal tides');
  fireEvent.changeText(input, 'Tide notes');
  fireEvent(input, 'submitEditing');
  await waitFor(() =>
    expect(chatSessionStore.updateSessionTitleBySessionId).toHaveBeenCalledWith(
      'tide',
      'Tide notes',
    ),
  );
  expect(chatSessionStore.setActiveSession).not.toHaveBeenCalled();
});

it('never shows a failed read as an empty history, and reads again on request', () => {
  const store = chatSessionStore as unknown as {sessionListError: boolean};
  chatSessionStore.sessions = [];
  store.sessionListError = true;
  try {
    const view = renderDrawer();
    expect(view.getByText('Your saved chats could not be read.')).toBeTruthy();
    expect(view.queryByText('Your conversations will appear here.')).toBeNull();
    fireEvent.changeText(view.getByLabelText('Search chats'), 'tide');
    expect(view.queryByText('No chats found')).toBeNull();
    fireEvent.press(view.getByText('Try again'));
    expect(chatSessionStore.retrySessionList).toHaveBeenCalledTimes(1);
  } finally {
    store.sessionListError = false;
  }
});

describe('search inside messages', () => {
  const find = jest.mocked(chatSessionStore.findInMessages);
  const status = (view: ReturnType<typeof renderDrawer>) =>
    view.getByTestId('history-search-status').props.children;

  beforeEach(() => {
    jest.useFakeTimers();
    find.mockReset().mockResolvedValue(new Map());
  });
  afterEach(() => {
    jest.useRealTimers();
    find.mockReset().mockResolvedValue(new Map());
  });

  const type = (view: ReturnType<typeof renderDrawer>, text: string) =>
    fireEvent.changeText(view.getByLabelText('Search chats'), text);
  const pause = () => act(() => jest.advanceTimersByTimeAsync(300));

  it('lists a chat whose title does not match, with the matching words', async () => {
    find.mockResolvedValue(new Map([['rain', 'Plant ferns in the shade']]));
    const view = renderDrawer();
    type(view, 'Ferns');
    expect(status(view)).toBe('Searching messages…');
    expect(view.queryByText('No chats found')).toBeNull();
    await pause();
    expect(find.mock.calls).toEqual([[['rain', 'tide'], 'ferns']]);
    expect(view.getByText('Rain garden')).toBeTruthy();
    expect(view.getByText('Plant ferns in the shade')).toBeTruthy();
    expect(view.queryByText('Coastal tides')).toBeNull();
    expect(status(view)).toBe('1 of 2');
    type(view, '');
    expect(view.queryByText('Plant ferns in the shade')).toBeNull();
    expect(view.getByText('Coastal tides')).toBeTruthy();
  });

  it('reads once after a pause and drops the result of an older text', async () => {
    let finishOld!: (found: Map<string, string>) => void;
    find.mockReturnValueOnce(
      new Promise(resolve => {
        finishOld = resolve;
      }),
    );
    const view = renderDrawer();
    type(view, 'f');
    type(view, 'fe');
    await pause();
    type(view, 'moon');
    await pause();
    await act(async () => finishOld(new Map([['rain', 'Old ferns']])));
    expect(find.mock.calls.map(call => call[1])).toEqual(['fe', 'moon']);
    expect(view.queryByText('Old ferns')).toBeNull();
    expect(view.getByText('No chats found')).toBeTruthy();
  });

  it('reads many chats in parts and keeps the matches of each part', async () => {
    chatSessionStore.sessions = Array.from({length: 45}, (_, i) => ({
      ...originalSessions[0],
      id: `chat-${i}`,
      title: `Chat ${i}`,
      date: new Date(2026, 0, 1, 0, 60 - i).toISOString(),
    }));
    find
      .mockResolvedValueOnce(new Map([['chat-3', 'first part']]))
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map([['chat-44', 'last part']]));
    const view = renderDrawer();
    type(view, 'part');
    await pause();
    expect(find.mock.calls.map(call => call[0].length)).toEqual([20, 20, 5]);
    expect(view.getByText('first part')).toBeTruthy();
    expect(view.getByText('last part')).toBeTruthy();
    expect(status(view)).toBe('2 of 45');
  });

  it('says that messages could not be searched, and searches again on request', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    find.mockRejectedValueOnce(new Error('disk'));
    const view = renderDrawer();
    type(view, 'ferns');
    await pause();
    expect(view.getByText('Some messages could not be searched.')).toBeTruthy();
    expect(view.queryByText('No chats found')).toBeNull();
    find.mockResolvedValue(new Map([['rain', 'Plant ferns']]));
    fireEvent.press(view.getByText('Try again'));
    await pause();
    expect(view.queryByTestId('history-search-failed')).toBeNull();
    expect(view.getByText('Plant ferns')).toBeTruthy();
  });

  it('searches again when the history opens again', async () => {
    const view = renderDrawer();
    type(view, 'ferns');
    await pause();
    fireEvent.press(view.getByTestId('drawer-item-documents'));
    await pause();
    expect(find).toHaveBeenCalledTimes(1);
    find.mockResolvedValue(new Map([['rain', 'New ferns']]));
    act(() => navigation.openDrawer());
    await pause();
    expect(find).toHaveBeenCalledTimes(2);
    expect(view.getByText('New ferns')).toBeTruthy();
  });
});

describe('QA-102 pending conversation selection', () => {
  afterEach(() => {
    jest.mocked(chatSessionStore.setActiveSession).mockReset();
  });

  function pauseFirstRead() {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    const select = jest.mocked(chatSessionStore.setActiveSession);
    select.mockClear();
    select.mockReturnValueOnce(pending);
    return {select, finish};
  }

  it('stays on Documents if an earlier conversation finishes loading', async () => {
    const {finish} = pauseFirstRead();
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText('Coastal tides'));
    fireEvent.press(view.getByTestId('drawer-item-documents'));
    await waitFor(() => expect(view.getByText('Imported files')).toBeTruthy());
    await act(async () => finish());
    expect(Boolean(view.queryByText('Current conversation'))).toBe(false);
    expect(view.getByText('Imported files')).toBeTruthy();
  });

  it('honors a second conversation choice before the first one loads', async () => {
    const {select, finish} = pauseFirstRead();
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText('Coastal tides'));
    await act(async () => {
      fireEvent.press(view.getByLabelText('Rain garden'));
    });
    await act(async () => finish());
    expect(select.mock.calls).toEqual([['tide'], ['rain']]);
    expect(view.getByText('Current conversation')).toBeTruthy();
  });

  it('does not switch screens if the selected conversation was removed', async () => {
    const {finish} = pauseFirstRead();
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText('Coastal tides'));
    await act(async () => {
      chatSessionStore.sessions = chatSessionStore.sessions.filter(
        s => s.id !== 'tide',
      );
      finish();
    });
    expect(Boolean(view.queryByText('Current conversation'))).toBe(false);
    expect(view.getByText('Local models')).toBeTruthy();
  });

  it('ignores the earlier load while the newer conversation is pending', async () => {
    const {select, finish} = pauseFirstRead();
    let finishSecond!: () => void;
    select.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finishSecond = resolve;
      }),
    );
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText('Coastal tides'));
    fireEvent.press(view.getByLabelText('Rain garden'));
    await act(async () => finish());
    expect(Boolean(view.queryByText('Current conversation'))).toBe(false);
    fireEvent.press(view.getByLabelText('Rain garden'));
    await act(async () => finishSecond());
    expect(select.mock.calls).toEqual([['tide'], ['rain']]);
    expect(view.getByText('Current conversation')).toBeTruthy();
  });

  it('opens the same pending chat just once', async () => {
    const {select, finish} = pauseFirstRead();
    const view = renderDrawer();
    fireEvent.press(view.getByLabelText('Coastal tides'));
    fireEvent.press(view.getByLabelText('Coastal tides'));
    await act(async () => finish());
    expect(select).toHaveBeenCalledTimes(1);
    expect(view.getByText('Current conversation')).toBeTruthy();
  });
});
