import React from 'react';
import {Alert, FlatList, Linking, ScrollView, StyleSheet} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {EMPTY_REPLY} from '../../../services/templates';
import {assistant, user} from '../../../utils/chat';
import {ANSWER_REPORT_URL} from '../../../utils/answerReport';
import type {MessageType} from '../../../utils/types';
import {Conversation} from '../Conversation';

const turn: MessageType.AssistantTurn = {
  id: 'turn',
  author: assistant,
  type: 'assistant_turn',
  steps: [{content: 'Paris.', reasoningContent: 'Choose the capital.'}],
};

it('keeps reasoning closed while the final answer stays visible', () => {
  const view = render(<Conversation messages={[turn]} generating={false} />);
  expect(view.getByText('Paris.')).toBeTruthy();
  expect(view.queryByText('Choose the capital.')).toBeNull();
  fireEvent.press(view.getByRole('button', {name: 'Thinking'}));
  expect(view.getByText('Choose the capital.')).toBeTruthy();
  fireEvent.press(view.getByRole('button', {name: 'Thinking'}));
  expect(view.queryByText('Choose the capital.')).toBeNull();
  expect(view.getByText('Paris.')).toBeTruthy();
});

it('shows a next step for a finished reasoning-only reply and preserves the reasoning', () => {
  const finished = {...turn, steps: [{reasoningContent: 'Still considering.'}]};
  const view = render(
    <Conversation messages={[finished]} generating={false} />,
  );
  expect(view.getByText(EMPTY_REPLY)).toBeTruthy();
  expect(view.queryByText('Still considering.')).toBeNull();
  fireEvent.press(view.getByText('Thinking'));
  expect(view.getByText('Still considering.')).toBeTruthy();
});

it('does not show the empty-answer message while a reply streams', () => {
  const stream = {
    ...turn,
    steps: [{reasoningContent: 'Still considering.', partial: true}],
  };
  const view = render(<Conversation messages={[stream]} generating />);
  expect(view.getByText('Thinking')).toBeTruthy();
  expect(view.queryByText(EMPTY_REPLY)).toBeNull();
});

it('renders a saved text reply that contains model thinking tags', () => {
  const saved: MessageType.Text = {
    id: 'legacy',
    author: assistant,
    type: 'text',
    text: '<think>Choose the capital.</think>Paris.',
  };
  const view = render(<Conversation messages={[saved]} generating={false} />);
  expect(view.getByText('Paris.')).toBeTruthy();
  expect(view.queryByText(/<think>/)).toBeNull();
});

it('renders an imported answer with a null thinking field', () => {
  const steps = JSON.parse('[{"content":"Kept","reasoningContent":null}]');
  const view = render(
    <Conversation messages={[{...turn, steps}]} generating={false} />,
  );
  expect(view.getByText('Kept')).toBeTruthy();
  expect(view.queryByText('Thinking')).toBeNull();
  expect(view.queryByText(EMPTY_REPLY)).toBeNull();
});

it('shows emphasis in an answer and leaves code examples intact', () => {
  const finished = {...turn, steps: [{content: 'The sky is **blue**.'}]};
  const view = render(
    <Conversation messages={[finished]} generating={false} />,
  );
  expect(view.getByText('The sky is blue.')).toBeTruthy();
  const code = {...turn, steps: [{content: 'Use `**blue**` for bold.'}]};
  view.rerender(<Conversation messages={[code]} generating={false} />);
  expect(view.getByText('Use `**blue**` for bold.')).toBeTruthy();
});

const prompt: MessageType.Text = {
  id: 'question',
  author: user,
  type: 'text',
  text: 'Which city?',
};

it.each(['text', 'assistant_turn'])(
  'recovers an unclosed thinking tag in saved %s without a stop flag',
  type => {
    const text = '<think>Still choosing a city';
    const saved: MessageType.Any =
      type === 'text'
        ? {id: 'legacy', type, author: assistant, text}
        : {...turn, steps: [{content: text}]};
    const retry = jest.fn();
    const view = render(
      <Conversation
        messages={[saved, prompt]}
        generating={false}
        onRetry={retry}
      />,
    );
    expect(view.queryByText(EMPTY_REPLY)).toBeNull();
    expect(view.getByText('Interrupted')).toBeTruthy();
    fireEvent.press(view.getByText('Thinking'));
    expect(view.getByText('Still choosing a city')).toBeTruthy();
    fireEvent.press(view.getByText('Try again'));
    expect(retry).toHaveBeenCalledWith(prompt.text);
  },
);

it('offers recovery when an answer was interrupted before displaying text', () => {
  const retry = jest.fn();
  const cut = {...turn, steps: [], metadata: {interrupted: true}};
  const view = render(
    <Conversation
      messages={[cut, prompt]}
      generating={false}
      onRetry={retry}
    />,
  );
  expect(view.getByText('Interrupted')).toBeTruthy();
  expect(view.queryByText(EMPTY_REPLY)).toBeNull();
  expect(view.queryByText('Writing…')).toBeNull();
  fireEvent.press(view.getByRole('button', {name: 'Try again'}));
  expect(retry).toHaveBeenCalledWith(prompt.text);
});

it.each(['drag', 'send'])(
  'opens a saved chat at the measured end across 36 uneven rows, then holds it on %s',
  action => {
    const rows = Array.from({length: 36}, (_, index) => ({
      ...turn,
      id: String(index),
      steps: [{content: String(index).repeat(10 + index * 17)}],
    })).reverse();
    const view = render(
      <Conversation messages={rows} generating={false} openAtNewest />,
    );
    const list = () => view.UNSAFE_getByType(FlatList);
    expect(view.queryByText(rows[0].steps[0].content)).toBeTruthy();
    let height = 950;
    let offset = 0;
    const viewport = 400;
    const scroll = jest
      .spyOn(list().instance, 'scrollToOffset')
      .mockImplementation((...args) => {
        const position = args[0] as {offset: number};
        offset = Math.min(height - viewport, position.offset);
      });
    // Layout can correct its estimate when uneven cells are measured.
    act(() => list().props.onContentSizeChange?.(360, height));
    height = 2971;
    act(() => list().props.onContentSizeChange?.(360, height));
    expect(offset).toBe(height - viewport);
    scroll.mockClear();
    if (action === 'drag') {
      act(() =>
        list().props.onScrollBeginDrag?.({
          nativeEvent: {contentOffset: {x: 0, y: 600}},
        }),
      );
    } else {
      view.rerender(
        <Conversation
          messages={[turn, prompt, ...rows]}
          generating
          openAtNewest
        />,
      );
    }
    act(() => list().props.onContentSizeChange?.(360, 3400));
    expect(scroll).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  'keeps the reading offset on send and across 51 streamed chunks (manually scrolled: %s)',
  manual => {
    const history = [
      {
        ...turn,
        id: 'earlier',
        steps: [{content: 'Earlier message. '.repeat(80)}],
      },
    ];
    const view = render(<Conversation messages={history} generating={false} />);
    const list = () => view.UNSAFE_getByType(FlatList);
    const native = () =>
      view.UNSAFE_getByType(ScrollView).instance as React.ComponentRef<
        typeof ScrollView
      >;
    const viewport = 400;
    let height = 850;
    let offset = 0;
    const scrollTo = jest
      .spyOn(native(), 'scrollTo')
      .mockImplementation(options => {
        if (typeof options === 'object') {
          offset = Math.max(
            0,
            Math.min(options.y ?? offset, height - viewport),
          );
        }
      });
    const scrollToEnd = jest
      .spyOn(native(), 'scrollToEnd')
      .mockImplementation(() => {
        offset = Math.max(0, height - viewport);
      });
    const layout = () => {
      act(() => list().props.onContentSizeChange?.(360, height));
    };
    const renderChunk = (chunk: number) => {
      const stream = {
        ...turn,
        steps: [
          {
            content: 'Answer line. '.repeat(chunk),
            reasoningContent: 'Thinking line. '.repeat(chunk),
            partial: true,
          },
        ],
      };
      view.rerender(
        <Conversation messages={[stream, prompt, ...history]} generating />,
      );
      layout();
    };
    layout();
    if (manual) {
      act(() =>
        list().props.onScrollBeginDrag?.({
          nativeEvent: {contentOffset: {x: 0, y: offset}},
        }),
      );
      offset = 96;
      fireEvent.scroll(view.UNSAFE_getByType(ScrollView), {
        nativeEvent: {
          contentOffset: {x: 0, y: offset},
          contentSize: {width: 360, height},
          layoutMeasurement: {width: 360, height: viewport},
        },
      });
    }
    // Convert the native offset to the distance from the start of history.
    const readingOffset = () =>
      list().props.inverted ? height - viewport - offset : offset;
    const first = readingOffset();
    const calls = () =>
      scrollTo.mock.calls.length + scrollToEnd.mock.calls.length;
    view.rerender(<Conversation messages={[prompt, ...history]} generating />);
    height += 50;
    layout();
    expect(readingOffset()).toBe(first);
    height += 26;
    renderChunk(1);
    expect(readingOffset()).toBe(first);
    expect(calls()).toBe(0);
    fireEvent.press(view.getByText('Thinking'));
    for (let chunk = 2; chunk <= 51; chunk++) {
      height += 26;
      renderChunk(chunk);
      // With a bottom origin an unchanged numeric offset still moves the text.
      expect(readingOffset()).toBe(first);
      expect(calls()).toBe(0);
      expect(list().props.maintainVisibleContentPosition).toBeUndefined();
    }
    expect(view.getByText('Thinking line. '.repeat(51).trim())).toBeTruthy();
    expect(list().props.data.map((m: MessageType.Any) => m.id)).toEqual([
      'earlier',
      'question',
      'turn',
    ]);
  },
);

it('opens a 200-turn history without seeking and keeps the list chronological', () => {
  const rows = Array.from({length: 200}, (_, i) => [
    {...prompt, id: 'user-' + i},
    {...turn, id: 'reply-' + i},
  ])
    .flat()
    .reverse();
  const view = render(<Conversation messages={rows} generating={false} />);
  const list = view.UNSAFE_getByType(FlatList);
  expect(list.props.scrollsChildToFocus).toBe(false);
  expect(list.props.initialScrollIndex).toBeUndefined();
  expect(list.props.data[399].id).toBe('reply-199');
  expect(rows[0].id).toBe('reply-199');
  expect(
    StyleSheet.flatten(list.props.contentContainerStyle).justifyContent,
  ).not.toBe('center');
  view.rerender(
    <Conversation messages={[{...prompt, id: 'next'}, ...rows]} generating />,
  );
  expect(list.props.initialScrollIndex).toBeUndefined();
});

it('mounts both rows without a virtual spacer when opening a short stream', () => {
  const view = render(<Conversation messages={[turn, prompt]} generating />);
  const list = view.UNSAFE_getByType(FlatList);
  expect(list.props.initialScrollIndex).toBeUndefined();
  expect(list.props.data[0].id).toBe(prompt.id);
});

it('sizes a compact list to its messages and holds the 1st line while a reply streams', () => {
  const list = (view: ReturnType<typeof render>) =>
    view.UNSAFE_getByType(FlatList).props;
  const plain = render(<Conversation messages={[prompt]} generating />);
  expect(StyleSheet.flatten(list(plain).style)?.flexGrow).toBeUndefined();
  expect(
    StyleSheet.flatten(list(plain).contentContainerStyle).paddingTop,
  ).toBeUndefined();
  plain.unmount();

  const view = render(
    <Conversation messages={[prompt]} generating compactHeight />,
  );
  const native = view.UNSAFE_getByType(ScrollView)
    .instance as React.ComponentRef<typeof ScrollView>;
  const scrollTo = jest.spyOn(native, 'scrollTo');
  const scrollToEnd = jest.spyOn(native, 'scrollToEnd');
  // A list that shrinks still scrolls once the messages fill the screen.
  expect(StyleSheet.flatten(list(view).style)).toMatchObject({
    flexGrow: 0,
    flexShrink: 1,
  });
  const top = StyleSheet.flatten(list(view).contentContainerStyle).paddingTop;
  expect(top).toBeGreaterThan(12);
  for (let chunk = 1; chunk <= 51; chunk++) {
    const stream = {
      ...turn,
      steps: [{content: 'Answer line. '.repeat(chunk), partial: true}],
    };
    view.rerender(
      <Conversation messages={[stream, prompt]} generating compactHeight />,
    );
    act(() => list(view).onContentSizeChange?.(760, 100 + 26 * chunk));
    expect(
      StyleSheet.flatten(list(view).contentContainerStyle).paddingTop,
    ).toBe(top);
  }
  expect(scrollTo).not.toHaveBeenCalled();
  expect(scrollToEnd).not.toHaveBeenCalled();
});

describe('Report this answer', () => {
  const press = (button: string) => {
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)[2];
    act(() => {
      buttons.find((b: {text: string}) => b.text === button).onPress();
    });
  };

  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    (Clipboard.setString as jest.Mock).mockClear();
  });
  afterEach(() => jest.restoreAllMocks());

  it('copies the answer and opens the form only after confirmation', () => {
    const view = render(<Conversation messages={[turn]} generating={false} />);
    fireEvent.press(view.getByRole('button', {name: 'Report this answer'}));
    expect(Clipboard.setString).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
    press('Copy and open form');
    const copied = (Clipboard.setString as jest.Mock).mock.calls[0][0];
    expect(copied).toContain('Paris.');
    // Reasoning is not part of the reported answer.
    expect(copied).not.toContain('Choose the capital.');
    // Nothing from the conversation may travel in the address.
    expect(Linking.openURL).toHaveBeenCalledWith(ANSWER_REPORT_URL);
  });

  it('says the answer is copied when the form cannot open', async () => {
    (Linking.openURL as jest.Mock).mockRejectedValue(new Error('no browser'));
    const view = render(<Conversation messages={[turn]} generating={false} />);
    fireEvent.press(view.getByTestId('report-answer'));
    press('Copy and open form');
    await act(async () => {});
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Report this answer',
      expect.stringContaining('The answer is copied'),
    );
  });

  it('covers saved text replies, and skips prompts, notices, streams and empty replies', () => {
    const saved: MessageType.Text = {
      id: 'legacy',
      author: assistant,
      type: 'text',
      text: 'Paris.',
    };
    const view = render(<Conversation messages={[saved]} generating={false} />);
    expect(view.getByTestId('report-answer')).toBeTruthy();
    for (const [message, generating] of [
      [{...prompt}, false],
      [{...saved, metadata: {system: true}}, false],
      [{...turn, steps: [{content: 'Par', partial: true}]}, true],
      [{...turn, steps: [{reasoningContent: 'Hm.'}]}, false],
    ] as [MessageType.Any, boolean][]) {
      view.rerender(
        <Conversation messages={[message]} generating={generating} />,
      );
      expect(view.queryByTestId('report-answer')).toBeNull();
    }
  });
});

describe('the speed of an answer', () => {
  const timings = {predicted_n: 40, predicted_per_second: 7.46};
  const timed = {...turn, metadata: {timings}};
  const legacy: MessageType.Text = {
    id: 'legacy',
    author: assistant,
    type: 'text',
    text: 'Paris.',
    metadata: {timings},
  };

  it.each<[string, MessageType.Any]>([
    ['an answer', timed],
    ['a saved text reply', legacy],
  ])('is below %s', (_, message) => {
    const view = render(
      <Conversation messages={[message]} generating={false} />,
    );
    expect(view.getByTestId('answer-speed')).toHaveTextContent(
      '7.5 tokens/sec',
    );
  });

  it('is below each answer of a chat', () => {
    const view = render(
      <Conversation
        messages={[{...timed, id: 'second'}, prompt, timed]}
        generating={false}
      />,
    );
    expect(view.getAllByTestId('answer-speed')).toHaveLength(2);
  });

  it('waits until the answer is finished', () => {
    const view = render(<Conversation messages={[timed]} generating />);
    expect(view.queryByTestId('answer-speed')).toBeNull();
    view.rerender(<Conversation messages={[timed]} generating={false} />);
    expect(view.getByTestId('answer-speed')).toBeTruthy();
  });

  it.each<[string, object | undefined]>([
    ['was not measured', undefined],
    ['is missing from the timings', {predicted_n: 40}],
    ['is not a number', {predicted_per_second: 'NaN'}],
    ['is 0', {predicted_per_second: 0}],
    ['comes from 1 token', {predicted_n: 1, predicted_per_second: 1000000}],
  ])('is left out when it %s', (_, measured) => {
    const view = render(
      <Conversation
        messages={[{...turn, metadata: {timings: measured}}]}
        generating={false}
      />,
    );
    expect(view.getByText('Paris.')).toBeTruthy();
    expect(view.queryByTestId('answer-speed')).toBeNull();
  });

  it('is left out when the model wrote no answer', () => {
    const view = render(
      <Conversation
        messages={[{...timed, steps: [{reasoningContent: 'Hm.'}]}]}
        generating={false}
      />,
    );
    expect(view.getByText(EMPTY_REPLY)).toBeTruthy();
    expect(view.queryByTestId('answer-speed')).toBeNull();
  });
});

describe('sources of an answer about documents', () => {
  const source = (index: number, page: number) => ({
    index,
    docId: 'bike',
    title: 'Handbook',
    page,
    charStart: 5,
    charEnd: 25,
  });
  const answer = (content: string, metadata = {}) => ({
    ...turn,
    steps: [{content}],
    metadata: {sources: [source(1, 4), source(2, 7)], ...metadata},
  });

  it('opens the page that the answer names', () => {
    const onOpenSource = jest.fn();
    const view = render(
      <Conversation
        messages={[answer('230 kg [2]. See also [9].')]}
        generating={false}
        onOpenSource={onOpenSource}
      />,
    );
    expect(view.getByText('[2] Handbook · page 7')).toBeTruthy();
    expect(view.queryByTestId('answer-source-1')).toBeNull();
    fireEvent.press(
      view.getByRole('button', {name: 'Open source 2: Handbook, page 7'}),
    );
    expect(onOpenSource).toHaveBeenCalledWith(source(2, 7));
  });

  it('names no page of a file with 1 page, like a text file', () => {
    const sources = [{...source(1, 1), pageCount: 1}];
    const view = render(
      <Conversation
        messages={[answer('230 kg [1].', {sources})]}
        generating={false}
      />,
    );
    expect(view.getByText('[1] Handbook')).toBeTruthy();
    expect(
      view.getByRole('button', {name: 'Open source 1: Handbook'}),
    ).toBeTruthy();
  });

  it('keeps the sources and the report of a finished answer while another chat is answered', () => {
    const completionResult = {contextFull: false, isRemote: false};
    const view = render(
      <Conversation
        messages={[answer('230 kg [1].', {completionResult})]}
        generating
      />,
    );
    expect(view.getByTestId('answer-source-1')).toBeTruthy();
    expect(view.getByTestId('report-answer')).toBeTruthy();
  });

  it('says when the answer names none, and when a document was left out', () => {
    const view = render(
      <Conversation
        messages={[answer('230 kg.', {skippedDocuments: 1})]}
        generating={false}
      />,
    );
    expect(view.getByText(/^This answer names no source/)).toBeTruthy();
    expect(view.getByText(/^1 document could not be searched/)).toBeTruthy();
  });

  it('shows nothing while the answer streams, or without documents', () => {
    const view = render(
      <Conversation messages={[answer('230 kg [1]')]} generating />,
    );
    expect(view.queryByTestId('answer-sources')).toBeNull();
    view.rerender(<Conversation messages={[turn]} generating={false} />);
    expect(view.queryByTestId('answer-sources')).toBeNull();
  });
});

describe('an answer that was cut', () => {
  const question: MessageType.Text = {
    id: 'asked',
    author: user,
    type: 'text',
    text: 'Which city?',
  };
  const onRetry = jest.fn();
  const show = (
    answer: Partial<MessageType.AssistantTurn>,
    props: {canRetry?: boolean; generating?: boolean} = {},
    newer: MessageType.Any[] = [],
  ) =>
    render(
      <Conversation
        messages={[...newer, {...turn, ...answer}, question]}
        onRetry={props.canRetry === false ? undefined : onRetry}
        generating={props.generating ?? false}
      />,
    );
  const reasoningContent = 'Still considering.';

  beforeEach(() => onRetry.mockClear());

  it.each<[string, Partial<MessageType.AssistantTurn>]>([
    ['Android closed the app', {steps: [{reasoningContent, partial: true}]}],
    [
      'the run was stopped',
      {
        steps: [{reasoningContent, partial: false}],
        metadata: {interrupted: true, completionResult: {}},
      },
    ],
  ])(
    'keeps its thinking and asks again on request when %s',
    (_when, answer) => {
      const view = show(answer);
      expect(view.queryByText(EMPTY_REPLY)).toBeNull();
      expect(view.getByText('Interrupted')).toBeTruthy();
      fireEvent.press(view.getByText('Thinking'));
      expect(view.getByText(reasoningContent)).toBeTruthy();
      fireEvent.press(view.getByTestId('answer-retry'));
      expect(onRetry).toHaveBeenCalledWith(question.text);
    },
  );

  it('says so under the words it has, and when it has none', () => {
    const words = show({steps: [{content: 'Par', partial: true}]});
    expect(words.getByText('Par')).toBeTruthy();
    expect(words.getByTestId('answer-interrupted')).toBeTruthy();
    words.unmount();
    const none = show({steps: []});
    expect(none.getByTestId('answer-interrupted')).toBeTruthy();
    expect(none.queryByText(EMPTY_REPLY)).toBeNull();
  });

  it('offers no second try while no model is ready', () => {
    const view = show(
      {steps: [{content: 'Par', partial: true}]},
      {canRetry: false},
    );
    fireEvent.press(view.getByTestId('answer-retry'));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('offers a second try only for the newest answer', () => {
    const view = show({steps: [{content: 'Par', partial: true}]}, {}, [
      {...turn, id: 'newer'},
    ]);
    expect(view.getByTestId('answer-interrupted')).toBeTruthy();
    expect(view.queryByTestId('answer-retry')).toBeNull();
  });

  it('is not claimed for an answer that streams or is finished', () => {
    const streaming = show(
      {steps: [{content: 'Par', partial: true}]},
      {generating: true},
    );
    expect(streaming.queryByTestId('answer-interrupted')).toBeNull();
    streaming.unmount();
    expect(show({}).queryByTestId('answer-interrupted')).toBeNull();
  });
});

it('marks a damaged answer and still shows the other messages', () => {
  const damaged = {...turn, id: 'bad', steps: [], metadata: {damaged: true}};
  const view = render(
    <Conversation messages={[damaged, turn]} generating={false} />,
  );
  expect(view.getByText('Paris.')).toBeTruthy();
  expect(view.getByTestId('message-damaged')).toBeTruthy();
  expect(view.queryByText(EMPTY_REPLY)).toBeNull();
  expect(view.queryByTestId('answer-interrupted')).toBeNull();
});
