import {passes, unique5, visibleChars} from '../longAnswerProof';

const answer = Array.from({length: 1100}, (_, i) => `word${i}`)
  .join(' ')
  .slice(0, 5000);

it.each<[string, string, boolean, boolean]>([
  ['complete', answer, false, true],
  ['short', answer.slice(1), false, false],
  ['killed', answer, true, false],
  ['repeated', 'the same five words repeat. '.repeat(200), false, false],
  ['thinking only', '<think>' + answer + '</think>', false, false],
])('scores the %s fixture', (_, text, killed, expected) => {
  expect(
    passes({
      chars: visibleChars(text),
      unique5: unique5(text),
      killed,
      stop: 'model_end',
    }),
  ).toBe(expected);
});

it('counts Unicode code points in visible text only', () => {
  expect(
    visibleChars('🌊<think>abc<thought>123</thought></think>ü<analysis>draft'),
  ).toBe(2);
  expect(visibleChars('hidden</think>ok')).toBe(2);
  expect(unique5('a b c d e a b c d e')).toBe(5 / 6);
  expect(unique5('a b c d')).toBe(0);
});

it('rejects bad counters, interrupted replies and premature cutoffs', () => {
  const run = {chars: 6000, unique5: 0.6, stop: 'limit', killed: false};
  expect(passes(run)).toBe(true);
  expect(passes({...run, chars: 5391, tokenLimit: 3200})).toBe(true);
  expect(passes({...run, chars: 4999, tokenLimit: 3200})).toBe(false);
  for (const bad of [
    {stop: 'stalled'},
    {stop: 'error'},
    {chars: 5999},
    {chars: Infinity},
    {unique5: NaN},
    {unique5: 1.1},
  ]) {
    expect(passes({...run, ...bad})).toBe(false);
  }
});
