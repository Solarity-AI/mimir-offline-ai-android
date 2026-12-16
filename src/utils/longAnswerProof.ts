// Pure so the device runner and the host use the same thresholds and prompts.
export const LONG_ANSWER_PROMPTS = [
  'Explain how tides work in detail. Write at least 1,200 words in 8 numbered sections.',
  "Write a complete beginner's guide to baking bread at home. At least 1,200 words, with steps, times and common mistakes.",
  'Tell the history of the bicycle from 1817 to today. At least 1,200 words, in order of time.',
] as const;
export const PROMPT_IDS = ['tides', 'bread', 'bicycle'] as const;

// The engine separates reasoning first. Also discard embedded and unfinished
// blocks when a template returns literal tags in the content channel.
export function visibleText(text: string): string {
  let depth = 0;
  let pos = 0;
  let visible = '';
  const tags = /<(\/?)(?:think|thinking|thought|analysis)>/gi;
  let match: RegExpExecArray | null;
  while ((match = tags.exec(text)) !== null) {
    if (depth === 0) {
      visible = match[1] ? '' : visible + text.slice(pos, match.index);
    }
    depth = Math.max(0, depth + (match[1] ? -1 : 1));
    pos = tags.lastIndex;
  }
  return (visible + (depth ? '' : text.slice(pos))).trim();
}

export const visibleChars = (text: string) =>
  Array.from(visibleText(text)).length;

export function unique5(text: string): number {
  const words =
    visibleText(text)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const seen = new Set<string>();
  for (let i = 4; i < words.length; i++) {
    seen.add(words.slice(i - 4, i + 1).join(' '));
  }
  return words.length < 5 ? 0 : seen.size / (words.length - 4);
}

export function passes(run: {
  chars: number;
  unique5: number;
  killed: boolean;
  tokenLimit?: number;
  stop: string;
}): boolean {
  return (
    run.killed === false &&
    Number.isSafeInteger(run.chars) &&
    run.chars >= 5000 &&
    run.chars <= 6000 &&
    Number.isFinite(run.unique5) &&
    run.unique5 >= 0.6 &&
    run.unique5 <= 1 &&
    (run.stop === 'model_end' ||
      (run.stop === 'limit' &&
        (run.chars === 6000 ||
          run.tokenLimit === 2400 ||
          run.tokenLimit === 3200)))
  );
}
