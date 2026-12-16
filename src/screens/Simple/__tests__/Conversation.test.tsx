import React from 'react';
import {FlatList, ScrollView, StyleSheet} from 'react-native';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {EMPTY_REPLY} from '../../../services/templates';
import {assistant, user} from '../../../utils/chat';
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

it.each([false, true])(
  'keeps the reading offset across 50 streamed chunks (manually scrolled: %s)',
  manual => {
    const view = render(<Conversation messages={[prompt]} generating />);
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
      view.rerender(<Conversation messages={[stream, prompt]} generating />);
      layout();
    };
    layout();
    height += 26;
    renderChunk(1);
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
    const initialCalls = calls();
    expect(initialCalls).toBe(1);
    fireEvent.press(view.getByText('Thinking'));
    for (let chunk = 2; chunk <= 51; chunk++) {
      height += 26;
      renderChunk(chunk);
      // With a bottom origin an unchanged numeric offset still moves the text.
      expect(readingOffset()).toBe(first);
      expect(calls()).toBe(initialCalls);
      expect(list().props.maintainVisibleContentPosition).toBeUndefined();
    }
    expect(view.getByText('Thinking line. '.repeat(51).trim())).toBeTruthy();
    expect(list().props.data.map((m: MessageType.Any) => m.id)).toEqual([
      'question',
      'turn',
    ]);
  },
);

it('cancels initial reply placement when the reader drags before its layout', () => {
  const view = render(<Conversation messages={[prompt]} generating />);
  const list = () => view.UNSAFE_getByType(FlatList);
  const native = view.UNSAFE_getByType(ScrollView)
    .instance as React.ComponentRef<typeof ScrollView>;
  const end = jest.spyOn(native, 'scrollToEnd').mockClear();
  const scroll = jest.spyOn(native, 'scrollTo').mockClear();
  act(() =>
    list().props.onScrollBeginDrag({nativeEvent: {contentOffset: {y: 32}}}),
  );
  view.rerender(<Conversation messages={[turn, prompt]} generating />);
  act(() => list().props.onContentSizeChange(360, 1000));
  expect(end).not.toHaveBeenCalled();
  expect(scroll).not.toHaveBeenCalled();
});

it('opens a 200-turn history at its latest row and keeps the list chronological', () => {
  const rows = Array.from({length: 200}, (_, i) => [
    {...prompt, id: 'user-' + i},
    {...turn, id: 'reply-' + i},
  ])
    .flat()
    .reverse();
  const view = render(<Conversation messages={rows} generating={false} />);
  const list = view.UNSAFE_getByType(FlatList);
  expect(list.props.initialScrollIndex).toBe(399);
  expect(list.props.data[399].id).toBe('reply-199');
  expect(rows[0].id).toBe('reply-199');
  expect(
    StyleSheet.flatten(list.props.contentContainerStyle).justifyContent,
  ).not.toBe('center');
  view.rerender(
    <Conversation messages={[{...prompt, id: 'next'}, ...rows]} generating />,
  );
  expect(list.props.initialScrollIndex).toBe(399);
});

it('mounts both rows without a virtual spacer when opening a short stream', () => {
  const view = render(<Conversation messages={[turn, prompt]} generating />);
  const list = view.UNSAFE_getByType(FlatList);
  expect(list.props.initialScrollIndex).toBeUndefined();
  expect(list.props.data[0].id).toBe(prompt.id);
});
