import * as React from 'react';
import {observable, runInAction} from 'mobx';
import {
  launchCamera,
  launchImageLibrary,
  type ImagePickerResponse,
} from 'react-native-image-picker';
import {textMessage, user} from '../../../../jest/fixtures';
import {sessionFixtures} from '../../../../jest/fixtures/chatSessions';
import {act, fireEvent, render} from '../../../../jest/test-utils';
import {ChatView} from '../ChatView';
import {chatSessionStore, modelStore} from '../../../store';
import {l10n} from '../../../locales';

jest.mock('../../ChatEmptyPlaceholder', () => ({
  ChatEmptyPlaceholder: jest.fn(() => null),
}));
jest.mock('react-native-image-picker', () => ({
  launchCamera: jest.fn(),
  launchImageLibrary: jest.fn(),
}));

const session = observable.box<string | null>('session-1');
const original = Object.getOwnPropertyDescriptor(
  chatSessionStore,
  'activeSessionId',
)!;
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(chatSessionStore, 'activeSessionId', {
    configurable: true,
    get: () => session.get(),
    set: (id: string | null) => session.set(id),
  });
  runInAction(() => {
    session.set('session-1');
    modelStore.activeModelId = 'test-model-id';
  });
  chatSessionStore.sessions =
    sessionFixtures as typeof chatSessionStore.sessions;
  jest
    .mocked(chatSessionStore.getDraft)
    .mockImplementation(key => (key === 'session-2' ? 'next draft' : ''));
});
afterEach(() => {
  Object.defineProperty(chatSessionStore, 'activeSessionId', original);
  runInAction(() => {
    modelStore.activeModelId = undefined;
  });
  jest.mocked(chatSessionStore.getDraft).mockReturnValue('');
});

async function openPicker(source: string) {
  const send = jest.fn();
  const view = render(
    <ChatView
      showImageUpload
      isVisionEnabled
      messages={[textMessage]}
      onSendPress={send}
      user={user}
    />,
    {withNavigation: true, withBottomSheetProvider: true},
  );
  const pick = source === 'Gallery' ? launchImageLibrary : launchCamera;
  let complete!: (result: ImagePickerResponse) => void;
  const pending = new Promise<ImagePickerResponse>(resolve => {
    complete = resolve;
  });
  jest.mocked(pick).mockReturnValueOnce(pending);
  fireEvent.press(view.getByLabelText('Add image'));
  fireEvent.press(await view.findByText(source));
  expect(pick).toHaveBeenCalledTimes(1);
  const finish = async (result: ImagePickerResponse) => {
    await act(async () => {
      complete(result);
      await pending;
    });
  };
  const changeChat = (id: string | null = 'session-2') => {
    act(() => {
      runInAction(() => {
        session.set(id);
      });
    });
    expect(
      view.getByPlaceholderText(l10n.en.components.chatInput.inputPlaceholder)
        .props.value,
    ).toBe(id === 'session-2' ? 'next draft' : '');
  };
  return {view, send, changeChat, finish};
}

const image = {assets: [{uri: 'file:///synthetic.jpg'}]};
it.each(['Gallery', 'Camera'])(
  'leaves %s attachments behind on a chat switch',
  async source => {
    const {view, changeChat, finish} = await openPicker(source);
    await finish(image);
    expect(view.getByLabelText('Image preview 1 of 1')).toBeTruthy();
    changeChat();
    expect(view.queryByLabelText('Image preview 1 of 1')).toBeNull();
  },
);
it.each(['Gallery', 'Camera'])(
  'does not add a late %s selection to a different chat',
  async source => {
    const {view, send, changeChat, finish} = await openPicker(source);
    changeChat();
    await finish(image);
    const attached = !!view.queryByLabelText('Image preview 1 of 1');
    fireEvent.press(
      view.getByLabelText(l10n.en.components.sendButton.accessibilityLabel),
    );
    expect(send.mock.calls[0]?.[0]).toEqual({type: 'text', text: 'next draft'});
    expect(attached).toBe(false);
  },
);
it('ignores a selection from a previous visit to the same chat', async () => {
  const {view, changeChat, finish} = await openPicker('Gallery');
  changeChat();
  changeChat('session-1');
  await finish(image);
  expect(view.queryByLabelText('Image preview 1 of 1')).toBeNull();
});

it('leaves the photo behind when starting a new chat', async () => {
  const {view, changeChat, finish} = await openPicker('Camera');
  await finish(image);
  changeChat(null);
  expect(view.queryByLabelText('Image preview 1 of 1')).toBeNull();
});

it.each(['Gallery', 'Camera'])(
  'sends a %s image once when staying in the same chat',
  async source => {
    const {view, send, finish} = await openPicker(source);
    await finish(image);
    fireEvent.changeText(
      view.getByPlaceholderText(l10n.en.components.chatInput.inputPlaceholder),
      'this chat',
    );
    fireEvent.press(
      view.getByLabelText(l10n.en.components.sendButton.accessibilityLabel),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual({
      type: 'text',
      text: 'this chat',
      imageUris: [image.assets[0].uri],
    });
    expect(view.queryByLabelText('Image preview 1 of 1')).toBeNull();
  },
);

it.each([
  ['Gallery', 'image-gallery'],
  ['Camera', 'camera-photo'],
])('restores auto release after cancelling %s', async (source, reason) => {
  const {view, finish} = await openPicker(source);
  await finish({didCancel: true});
  expect(modelStore.disableAutoRelease).toHaveBeenCalledWith(reason);
  expect(modelStore.enableAutoRelease).toHaveBeenCalledWith(reason);
  expect(view.queryByLabelText('Image preview 1 of 1')).toBeNull();
});

it.each(['stay', 'switch', 'return', 'write error', 'delete error'])(
  'keeps an edited photo in its chat during a delayed edit (%s)',
  async choice => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const {commitEdit, isEditMode} = chatSessionStore;
    const commit = jest.fn(async () => {
      await pending;
      if (choice === 'delete error') throw new Error('Delete failed');
    });
    const save = jest.mocked(chatSessionStore.addMessageToSession);
    try {
      Object.assign(chatSessionStore, {isEditMode: true, commitEdit: commit});
      const {view, send, changeChat, finish} = await openPicker('Gallery');
      await finish(image);
      const input = () =>
        view.getByPlaceholderText(
          l10n.en.components.chatInput.inputPlaceholder,
        );
      fireEvent.changeText(input(), 'Edited question');
      fireEvent.press(
        view.getByLabelText(l10n.en.components.sendButton.accessibilityLabel),
      );
      expect(commit).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      if (choice !== 'stay' && choice !== 'delete error') changeChat();
      if (choice === 'return') changeChat('session-1');
      expect(chatSessionStore.saveDraft).not.toHaveBeenCalledWith(
        'session-1',
        'Edited question',
      );
      if (choice === 'write error') {
        save.mockRejectedValueOnce(new Error('Write failed'));
      }
      await act(async () => {
        release();
        await pending;
      });
      const expected = {
        text: 'Edited question',
        type: 'text',
        imageUris: [image.assets[0].uri],
      };
      if (choice === 'delete error') {
        expect(send).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(input().props.value).toBe(expected.text);
        expect(view.getByLabelText('Image preview 1 of 1')).toBeTruthy();
        return;
      }
      if (choice === 'stay') {
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toEqual(expected);
        expect(save).not.toHaveBeenCalled();
        return;
      }
      expect(send).not.toHaveBeenCalled();
      expect(input().props.value).toBe(choice === 'return' ? '' : 'next draft');
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({...expected, author: user}),
      );
      if (choice === 'write error') {
        expect(chatSessionStore.saveDraft).toHaveBeenCalledWith(
          'session-1',
          'Edited question',
        );
      } else {
        expect(chatSessionStore.saveDraft).not.toHaveBeenCalled();
      }
    } finally {
      Object.assign(chatSessionStore, {isEditMode, commitEdit});
    }
  },
);
