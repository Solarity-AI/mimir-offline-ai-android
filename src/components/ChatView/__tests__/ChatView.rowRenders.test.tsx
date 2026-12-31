import * as React from 'react';
import {View} from 'react-native';
import {observable, runInAction} from 'mobx';

import {imageMessage, textMessage, user} from '../../../../jest/fixtures';
import {act, fireEvent, render} from '../../../../jest/test-utils';
import {chatSessionStore, modelStore} from '../../../store';
import {MessageType} from '../../../utils/types';

import {ChatView} from '../ChatView';

jest.useFakeTimers();

const assistant = {id: 'assistant-id'};

// Runs once per render of a message row, so its calls show which rows rendered.
const renderBubble = jest.fn(({child}: {child: React.ReactNode}) => (
  <View>{child}</View>
));

const renderedRows = () =>
  (renderBubble.mock.calls as unknown as [{message: MessageType.Any}][]).map(
    ([{message}]) => message.id,
  );

const setStatus = (status: 'idle' | 'streaming_text') =>
  runInAction(() => {
    chatSessionStore.agentUiState = {
      status,
      pendingTalentNames: [],
      hitMaxTurns: false,
    };
  });

const text = (
  id: string,
  author: MessageType.Any['author'],
  createdAt: number,
): MessageType.Text => ({
  ...textMessage,
  id,
  author,
  createdAt,
  text: `Text of ${id}`,
});

const renderChat = () => {
  const messages = observable.array<MessageType.Any>([
    text('answer', assistant, 4),
    text('question', user, 3),
    {...imageMessage, id: 'picture', author: user, createdAt: 2},
    text('old-answer', assistant, 1),
  ]);
  const chat = (isStreaming: boolean) => (
    <ChatView
      isStreaming={isStreaming}
      messages={messages}
      onSendPress={jest.fn()}
      renderBubble={renderBubble}
      user={user}
    />
  );
  const view = render(chat(false), {
    withNavigation: true,
    withBottomSheetProvider: true,
  });
  act(() => {
    jest.runOnlyPendingTimers();
  });
  expect(new Set(renderedRows())).toEqual(
    new Set(['answer', 'question', 'picture', 'old-answer']),
  );
  renderBubble.mockClear();
  return {messages, startReply: () => view.rerender(chat(true)), view};
};

beforeEach(() => {
  renderBubble.mockClear();
  runInAction(() => {
    modelStore.activeModelId = 'test-model';
  });
  setStatus('idle');
});

afterAll(() => setStatus('idle'));

describe('ChatView message rows', () => {
  it('renders only the streamed row when its text grows', () => {
    const {messages, view} = renderChat();

    act(() =>
      runInAction(() => {
        (messages[0] as MessageType.Text).text = 'Text of answer, longer';
      }),
    );

    expect(view.getByText('Text of answer, longer')).toBeTruthy();
    expect(new Set(renderedRows())).toEqual(new Set(['answer']));
  });

  it('renders only the newest row when the reply starts', () => {
    const {startReply} = renderChat();

    setStatus('streaming_text');
    startReply();

    expect(new Set(renderedRows())).toEqual(new Set(['answer']));
  });

  it('renders no row while the user types', () => {
    const {view} = renderChat();

    fireEvent.changeText(view.getByTestId('chat-input'), 'Next question');

    expect(view.getByDisplayValue('Next question')).toBeTruthy();
    expect(renderedRows()).toEqual([]);
  });

  it('renders an older row again when that message is replaced', () => {
    const {messages, view} = renderChat();

    act(() =>
      runInAction(() => {
        messages[3] = {
          ...(messages[3] as MessageType.Text),
          text: 'Changed old answer',
        };
      }),
    );

    expect(view.getByText('Changed old answer')).toBeTruthy();
    expect(new Set(renderedRows())).toEqual(new Set(['old-answer']));
  });
});
