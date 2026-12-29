import React from 'react';
import {Alert, Text} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {runInAction} from 'mobx';
import {useNavigation, type NavigationProp} from '@react-navigation/native';
import {createDrawerNavigator} from '@react-navigation/drawer';
import {render, fireEvent, act, waitFor} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {ModelLibrary, resetOpenCategories} from '../ModelLibrary';

type Pages = {Models: undefined; Chat: undefined; Documents: undefined};
const Drawer = createDrawerNavigator<Pages>();
const Chat = () => <Text>Conversation page</Text>;
const Documents = () => {
  const navigation = useNavigation<NavigationProp<Pages>>();
  return (
    <Text onPress={() => navigation.navigate('Models')}>Document page</Text>
  );
};
const Library = () => {
  const navigation = useNavigation<NavigationProp<Pages>>();
  return (
    <>
      <Text onPress={() => navigation.navigate('Documents')}>
        See documents
      </Text>
      <ModelLibrary
        memory={{
          deviceMemoryBytes: 12e9,
          availableBytes: 6e9,
          lowMemory: false,
        }}
      />
    </>
  );
};

const model = createModel({
  id: 'Tiny',
  name: 'Tiny',
  filename: 'Tiny.gguf',
  size: 800e6,
  isDownloaded: true,
  origin: ModelOrigin.HF,
});

function openLibrary(installed = true) {
  resetOpenCategories();
  runInAction(() => {
    modelStore.models = installed ? [model] : [];
    modelStore.engine = undefined;
    modelStore.activeModelId = undefined;
    modelStore.libraryReady = true;
    modelStore.isContextLoading = false;
    modelStore.modelFolder.busy = false;
  });
  const view = render(
    <Drawer.Navigator screenOptions={{headerShown: false}}>
      <Drawer.Screen name="Models" component={Library} />
      <Drawer.Screen name="Documents" component={Documents} />
      <Drawer.Screen name="Chat" component={Chat} />
    </Drawer.Navigator>,
    {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
  );
  for (const cards of [/^category-card-/, /^size-card-/]) {
    for (const card of view.getAllByTestId(cards)) {
      if (!card.props.accessibilityState?.expanded) fireEvent.press(card);
    }
  }
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(DeviceInfo, 'getFreeDiskStorage').mockResolvedValue(30e9);
});
afterEach(() => {
  jest.restoreAllMocks();
});

function pause() {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  return {pending, finish};
}
function loaded() {
  runInAction(() => {
    modelStore.activeModelId = model.id;
    modelStore.engine = {} as NonNullable<typeof modelStore.engine>;
  });
}
function currentPage(view: ReturnType<typeof render>) {
  return ['Document page', 'Conversation page', 'See documents'].filter(label =>
    view.queryByText(label),
  );
}
it.each(['stay', 'leave', 'return'])(
  'finishes a model load after choosing to %s',
  async choice => {
    const {finish, pending} = pause();
    jest.mocked(modelStore.selectModel).mockImplementationOnce(async () => {
      await pending;
      loaded();
    });
    const view = openLibrary();
    fireEvent.press(view.getByLabelText('Load Tiny'));
    expect(modelStore.selectModel).toHaveBeenCalledTimes(1);
    if (choice !== 'stay') {
      fireEvent.press(view.getByText('See documents'));
      expect(await view.findByText('Document page')).toBeTruthy();
      if (choice === 'return') {
        fireEvent.press(view.getByText('Document page'));
        expect(await view.findByText('See documents')).toBeTruthy();
      }
    }
    await act(async () => {
      finish();
      await pending;
    });
    expect(modelStore.activeModelId).toBe(model.id);
    expect(currentPage(view)).toEqual([
      choice === 'stay'
        ? 'Conversation page'
        : choice === 'leave'
          ? 'Document page'
          : 'See documents',
    ]);
  },
);
it('allows a retry after the first load fails', async () => {
  jest
    .mocked(modelStore.selectModel)
    .mockRejectedValueOnce(new Error('load failed'))
    .mockImplementationOnce(async () => {
      loaded();
    });
  const view = openLibrary();
  await act(async () => {
    fireEvent.press(view.getByLabelText('Load Tiny'));
  });
  expect(currentPage(view)).toEqual(['See documents']);
  await act(async () => {
    fireEvent.press(view.getByLabelText('Load Tiny'));
  });
  expect(currentPage(view)).toEqual(['Conversation page']);
});
it.each([true, false])(
  'starts a first download without overriding a newer page (leave %s)',
  async leave => {
    const {pending, finish} = pause();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest
      .mocked(modelStore.downloadHFModel)
      .mockImplementationOnce(() => pending);
    const view = openLibrary(false);
    const catalog = LIBRARY_CATALOG.find(
      m => m.category === 'uncensored' && m.tier === 'medium',
    )!;
    const action = await view.findByTestId(
      'recommended-download-' + catalog.id,
    );
    await waitFor(() => expect(action).not.toBeDisabled());
    fireEvent.press(action);
    const confirm = alert.mock.calls[0][2]?.find(b => b.style !== 'cancel');
    expect(confirm?.onPress).toBeDefined();
    act(() => {
      confirm?.onPress?.();
    });
    expect(modelStore.downloadHFModel).toHaveBeenCalledTimes(1);
    if (leave) {
      fireEvent.press(view.getByText('See documents'));
      expect(await view.findByText('Document page')).toBeTruthy();
    }
    await act(async () => {
      finish();
      await pending;
    });
    expect(currentPage(view)).toEqual([
      leave ? 'Document page' : 'Conversation page',
    ]);
  },
);
