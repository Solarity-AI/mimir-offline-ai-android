import {Template} from '@huggingface/jinja';

import {loadTemplateFixtures} from '../../templates/__tests__/fixtures';
import {summaryBlock} from '../summary';

// A compacted prompt as the chat hook sends it: one system message carrying
// the summary, kept history starting on a user message, an earlier assistant
// turn with its reasoning, then the message being sent.
const compacted = [
  {
    role: 'system',
    content: `You are a helpful assistant.\n\n${summaryBlock(
      'The user is planning a trip.',
    )}`,
  },
  {role: 'user', content: 'Which month is best?'},
  {
    role: 'assistant',
    content: 'May.',
    reasoning_content: 'EARLIER_REASONING weighing the seasons',
  },
  {role: 'user', content: 'And the cost?'},
  {role: 'assistant', content: 'About the same.'},
  {role: 'user', content: 'Thanks, book it.'},
];

describe('compacted prompts render in every template family', () => {
  it.each(loadTemplateFixtures().map(fixture => [fixture.family, fixture]))(
    '%s',
    (_family, fixture) => {
      const prompt = new Template(fixture.chatTemplate).render({
        ...fixture.templateKwargs,
        messages: compacted,
        bos_token: fixture.bosToken,
        eos_token: fixture.eosToken,
      });
      expect(prompt).toContain('The user is planning a trip.');
      expect(prompt).toContain('Thanks, book it.');
      // Earlier reasoning is not in the prompt, which is why the token
      // counter leaves `reasoning_content` out.
      expect(prompt).not.toContain('EARLIER_REASONING');
    },
  );
});
