import React from 'react';
import {Alert} from 'react-native';
import {runInAction} from 'mobx';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {modelsList} from '../../../../jest/fixtures/models';
import {chatSessionStore} from '../../../store';
import type {Model} from '../../../utils/types';
import {ChatThinking} from '../ChatThinking';

const setThinking = jest.mocked(chatSessionStore.setThinkingEnabled);
const ON = 'Thinking is on in this chat. Turn it off';
const OFF = 'Thinking is off in this chat. Turn it on';

const show = (
  enabled: boolean,
  {supportsThinking = true as boolean | undefined, disabled = false} = {},
) => {
  runInAction(() => {
    (chatSessionStore as {thinkingEnabled: boolean}).thinkingEnabled = enabled;
  });
  const model = {
    ...modelsList[0],
    reasoning: undefined,
    supportsThinking,
  } as Model;
  return render(<ChatThinking model={model} disabled={disabled} />);
};

beforeEach(() => setThinking.mockReset().mockResolvedValue(undefined));

it.each([
  [true, ON],
  [false, OFF],
])('when thinking is %s, a tap sets the opposite', async (enabled, label) => {
  const view = show(enabled);
  await act(async () => {
    fireEvent.press(view.getByLabelText(label));
  });
  expect(setThinking).toHaveBeenCalledTimes(1);
  expect(setThinking).toHaveBeenCalledWith(!enabled);
});

it.each([false, undefined])(
  'is hidden when the model is not known to think (%s)',
  supportsThinking => {
    const model = {...modelsList[0], reasoning: undefined, supportsThinking};
    const view = render(
      <ChatThinking model={model as Model} disabled={false} />,
    );
    expect(view.queryByTestId('chat-thinking')).toBeNull();
  },
);

it('says so when the choice cannot be saved, and can be tapped again', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setThinking.mockRejectedValueOnce(new Error('disk full'));
  const view = show(true);
  await act(async () => {
    fireEvent.press(view.getByTestId('chat-thinking'));
  });
  expect(alert).toHaveBeenCalledWith(
    'The thinking setting could not be saved. Try again.',
  );
  await act(async () => {
    fireEvent.press(view.getByLabelText(ON));
  });
  expect(setThinking).toHaveBeenCalledTimes(2);
  alert.mockRestore();
});

it('cannot be changed while an answer is written', () => {
  const view = show(true, {disabled: true});
  fireEvent.press(view.getByTestId('chat-thinking'));
  expect(setThinking).not.toHaveBeenCalled();
});
