import type {SessionMetaData} from '../../../store/ChatSessionStore';
import {GenerationSlot} from '../../../store/generationLease';
import {
  cancelTitle,
  cleanTitle,
  finishFirstExchange,
  generateTitle,
  provisionalTitle,
  startTitle,
} from '../chatTitle';
import {createTokenCounter} from '../tokens';

const prompt = 'How do tides work?';
const answer = 'The Moon attracts ocean water.';
const title = 'How Lunar Tides Work';

it.each([
  '',
  'Too brief',
  'This title has more than 6 words',
  'A'.repeat(40) + ' new topic',
  'Title: ',
  '<think>Hidden note</think>',
  'First line\nsecond line',
  '**An invalid title**',
  'One "word" quoted',
  "Some 'words' quoted",
  'Quoted „words‟ here',
])('rejects unusable output %s', value => {
  expect(cleanTitle(value)).toBeUndefined();
});
it.each([
  'Ay ve Gelgitler',
  'İstanbul İçin Gezi Önerileri',
  'Cómo Funcionan Las Mareas',
  '月 と 海の潮汐',
])('keeps the language and strips wrapping quotes from %s', value => {
  expect(cleanTitle('“' + value + '”')).toBe(value);
});
it.each(['潮汐的形成原理', '月の引力と潮の満ち引き', 'การเกิดน้ำขึ้นน้ำลง'])(
  'keeps a title written without spaces: %s (#295)',
  value => {
    expect(cleanTitle(value)).toBe(value);
  },
);
it.each(['東京駅', '月の海', '我 爱 你', 'X Y Z'])(
  'keeps a title of 3 single characters: %s',
  value => {
    expect(cleanTitle(value)).toBe(value);
  },
);
it.each(['潮汐', '潮汐。', '月 海', '。。。。', '月 。'])(
  'rejects a too short or letterless unspaced title: %s',
  value => {
    expect(cleanTitle(value)).toBeUndefined();
  },
);
it('keeps the 6-word limit for a title that mixes scripts (#295)', () => {
  expect(cleanTitle('How do I say 水 in Thai or Lao')).toBeUndefined();
  expect(cleanTitle('Saying 水 in Thai')).toBe('Saying 水 in Thai');
});
it('keeps 40 Unicode characters without trailing dots or broken emoji', () => {
  expect(provisionalTitle('🍎'.repeat(45))).toBe('🍎'.repeat(40));
});

function setup() {
  const session = {title: prompt} as SessionMetaData;
  const engine = {
    completion: jest.fn(async () => ({text: title, content: title})),
    stopCompletion: jest.fn(async () => {}),
  };
  const lease = new GenerationSlot().tryAcquire(() => engine as any)!;
  const save = jest.fn(async (_name: string, _current: () => boolean) => {});
  const run = (model = 'selected') =>
    generateTitle(
      session,
      model,
      lease,
      createTokenCounter(),
      2048,
      ['</s>'],
      save,
    );
  return {session, engine, lease, save, run};
}
it('uses the 1st question and answer exclusively on the selected idle engine', async () => {
  const {session, engine, save, run} = setup();
  startTitle(session, 'selected', prompt);
  await run();
  expect(engine.completion).not.toHaveBeenCalled();
  finishFirstExchange(session, answer);
  await run('different');
  expect(engine.completion).not.toHaveBeenCalled();
  await run();
  const params = (engine.completion.mock.calls[0] as any[])[0];
  expect(params.messages[1].content).toContain(prompt);
  expect(params.messages[1].content).toContain(answer);
  expect(params.messages[0].content).toContain(
    'language of the initial question',
  );
  expect(params.enable_thinking).toBe(false);
  expect(save).toHaveBeenCalledWith(title, expect.any(Function));
  await run();
  expect(save).toHaveBeenCalledTimes(1);
});
it('ignores existing chats even if their names equal the prompt', async () => {
  const {session, engine, run} = setup();
  finishFirstExchange(session, answer);
  await run();
  expect(engine.completion).not.toHaveBeenCalled();
});
it('protects a manual edit even to the same visible name during generation', async () => {
  const {session, engine, run, save} = setup();
  startTitle(session, 'selected', prompt);
  finishFirstExchange(session, answer);
  engine.completion.mockImplementation(async () => {
    cancelTitle(session);
    return {text: title, content: title};
  });
  await run();
  expect(save).not.toHaveBeenCalled();
});
it('leaves the fallback in place for unusable output', async () => {
  const {session, engine, run, save} = setup();
  startTitle(session, 'selected', prompt);
  finishFirstExchange(session, answer);
  engine.completion.mockResolvedValue({text: '', content: ''});
  await run();
  expect(save).not.toHaveBeenCalled();
  expect(session.title).toBe(prompt);
});
it('discards an interrupted candidate, retrying only the original exchange', async () => {
  const {session, engine, lease, run, save} = setup();
  startTitle(session, 'selected', prompt);
  finishFirstExchange(session, answer);
  engine.completion.mockImplementationOnce(async () => {
    lease.abort();
    return {text: title, content: title};
  });
  await run();
  expect(engine.stopCompletion).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  finishFirstExchange(session, 'Unrelated later answer');
  const next = new GenerationSlot().tryAcquire(() => engine as any)!;
  await generateTitle(
    session,
    'selected',
    next,
    createTokenCounter(),
    2048,
    [],
    save,
  );
  expect(JSON.stringify(engine.completion.mock.calls[1])).toContain(answer);
  expect(JSON.stringify(engine.completion.mock.calls[1])).not.toContain(
    'Unrelated',
  );
  expect(save).toHaveBeenCalledTimes(1);
});

it('keeps the title request in Turkish for an unambiguous Turkish exchange', async () => {
  const {session, engine, run} = setup();
  const question = 'İstanbul yağmurlu olduğunda ne yapalım?';
  session.title = provisionalTitle(question);
  startTitle(session, 'selected', question);
  finishFirstExchange(session, 'Kapalıçarşı ve müzeleri gezebilirsiniz.');
  await run();
  const params = (engine.completion.mock.calls[0] as any[])[0];
  expect(params.messages[0].content).toContain('Türkçe');
  expect(params.messages[1].content).toContain(question);
  expect(params.messages[1].content).not.toContain('Title:');
});
