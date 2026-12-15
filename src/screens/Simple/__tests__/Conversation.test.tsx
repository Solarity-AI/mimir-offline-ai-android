import React from 'react';

import {fireEvent, render} from '../../../../jest/test-utils';
import {EMPTY_REPLY} from '../../../services/templates';
import {assistant} from '../../../utils/chat';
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
