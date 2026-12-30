import React from 'react';
import {Alert} from 'react-native';
import {runInAction} from 'mobx';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {chatSessionStore} from '../../../store';
import {ChatInstructions} from '../ChatInstructions';

const setPrompt = jest.mocked(chatSessionStore.setSystemPrompt);
const show = (saved = '', disabled = false) => {
  runInAction(() => {
    (chatSessionStore as {systemPrompt: string}).systemPrompt = saved;
  });
  return render(<ChatInstructions disabled={disabled} />);
};

beforeEach(() => setPrompt.mockReset().mockResolvedValue(undefined));

it('saves the typed text and closes', async () => {
  const view = show();
  fireEvent.press(view.getByLabelText('Instructions for this chat'));
  const input = view.getByTestId('chat-instructions-input');
  expect(input.props.value).toBe('');
  fireEvent.changeText(input, 'Answer briefly');
  await act(async () => {
    fireEvent.press(view.getByText('Save'));
  });
  expect(setPrompt).toHaveBeenCalledWith('Answer briefly');
  expect(view.queryByTestId('chat-instructions-input')).toBeNull();
});

it('says that a chat has instructions, and Cancel leaves them alone', () => {
  const view = show('Be formal');
  fireEvent.press(view.getByLabelText('Instructions for this chat, in use'));
  const input = view.getByTestId('chat-instructions-input');
  expect(input.props.value).toBe('Be formal');
  fireEvent.changeText(input, 'Use rhymes');
  fireEvent.press(view.getByText('Cancel'));
  expect(view.queryByTestId('chat-instructions-input')).toBeNull();
  expect(setPrompt).not.toHaveBeenCalled();
});

it('keeps the typed text open and says so when it cannot be saved', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setPrompt.mockRejectedValueOnce(new Error('disk full'));
  const view = show();
  fireEvent.press(view.getByTestId('chat-instructions'));
  fireEvent.changeText(
    view.getByTestId('chat-instructions-input'),
    'Use rhymes',
  );
  await act(async () => {
    fireEvent.press(view.getByText('Save'));
  });
  expect(alert).toHaveBeenCalledWith(
    'The instructions could not be saved. Try again.',
  );
  expect(view.getByTestId('chat-instructions-input').props.value).toBe(
    'Use rhymes',
  );
  alert.mockRestore();
});

it('cannot be opened while an answer is written', () => {
  const view = show('', true);
  fireEvent.press(view.getByTestId('chat-instructions'));
  expect(view.queryByTestId('chat-instructions-input')).toBeNull();
});
