// The fork's own tracker. The form holds only the template: the answer travels
// on the clipboard, so opening the page sends nothing from the conversation.
export const ANSWER_REPORT_URL =
  'https://github.com/Solarity-AI/mimir-offline-ai-android/issues/new?template=answer.md';

interface AnswerReportFacts {
  answer: string;
  appVersion: string;
  /** The loaded model. A saved reply does not record which model wrote it. */
  loadedModel?: string;
}

/** Plain text for the report form. Pure and offline. */
export const formatAnswerReport = ({
  answer,
  appVersion,
  loadedModel,
}: AnswerReportFacts): string =>
  [
    `App version: ${appVersion}`,
    `Model loaded when reported: ${loadedModel || 'none'}`,
    '',
    'Answer:',
    '',
    answer.trim(),
  ].join('\n');
