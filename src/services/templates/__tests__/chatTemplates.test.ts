import {Template} from '@huggingface/jinja';

import {isThinkingForcedOpen} from '../reasoningSplit';

import {loadTemplateFixtures} from './fixtures';

const fixtures = loadTemplateFixtures();

const render = (fixture: (typeof fixtures)[number]): string =>
  new Template(fixture.chatTemplate).render({
    ...fixture.templateKwargs,
    messages: fixture.messages,
    bos_token: fixture.bosToken,
    eos_token: fixture.eosToken,
  });

describe('chat template fixtures', () => {
  it('cover every supported family', () => {
    expect(fixtures.map(fixture => fixture.family)).toEqual(
      expect.arrayContaining([
        'qwen3',
        'qwen3-thinking',
        'gemma3',
        'llama3',
        'mistral',
        'phi4',
      ]),
    );
  });

  it.each(fixtures.map(fixture => [fixture.family, fixture]))(
    '%s renders the expected prompt',
    (_family, fixture) => {
      expect(render(fixture)).toBe(fixture.expectedPrompt);
    },
  );

  it('opens the thinking block in the prompt only for Qwen3 Thinking', () => {
    const forcedOpen = fixtures
      .filter(fixture =>
        isThinkingForcedOpen(fixture.expectedPrompt, fixture.reasoning),
      )
      .map(fixture => fixture.family);
    expect(forcedOpen).toEqual(['qwen3-thinking']);
  });

  it('drops earlier thinking from the Qwen3 history', () => {
    for (const fixture of fixtures.filter(f => f.family.startsWith('qwen3'))) {
      expect(fixture.messages.some(m => m.content.includes('<think>'))).toBe(
        true,
      );
      expect(fixture.expectedPrompt).not.toContain('The user asks for');
    }
  });
});
