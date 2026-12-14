import * as fs from 'fs';
import * as path from 'path';

import type {ReasoningTags} from '../reasoningSplit';

/** One family's chat template fixture (see `__fixtures__/*.json`). */
export interface TemplateFixture {
  family: string;
  description: string;
  /** Hugging Face repo the template was taken from. */
  source: string;
  bosToken: string;
  eosToken: string;
  /** Extra template variables, e.g. `add_generation_prompt`, `enable_thinking`. */
  templateKwargs: Record<string, unknown>;
  messages: {role: string; content: string}[];
  expectedPrompt: string;
  reasoning: ReasoningTags | null;
  /** A streamed reply and how it must split into thinking and answer. */
  stream: {
    tokens: string[];
    expectedReasoning: string;
    expectedContent: string;
  };
  chatTemplate: string;
}

const FIXTURE_DIR = path.join(__dirname, '..', '__fixtures__');

export function loadTemplateFixtures(): TemplateFixture[] {
  return fs
    .readdirSync(FIXTURE_DIR)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name =>
      JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8')),
    );
}
