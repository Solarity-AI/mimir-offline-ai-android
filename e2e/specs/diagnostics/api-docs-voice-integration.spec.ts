import {execFileSync} from 'child_process';

import {
  byExactTestId,
  byPartialText,
  byTestId,
  withinTestIdPrefix,
} from '../../helpers/selectors';
import {TIMEOUTS} from '../../fixtures/models';

declare const driver: WebdriverIO.Browser;

const {MIMIR_API_BASE_URL, MIMIR_API_KEY, MIMIR_SAY_COMMAND} = process.env;

/** New for each run: the app still has the document of the run before. */
const NAME = `mimir-integration-${Date.now()}`;
const FACT = 'The green pump needs new oil every 740 hours.';
const QUESTION = 'How often does the green pump need new oil?';
/** 1 request runs and 4 wait. */
const MAX_REQUESTS = 5;

/**
 * Needs an Android phone with a loaded chat model and the search model, for
 * example after `document-citations.spec.ts`. A reset of the app deletes both,
 * so run it without one, from e2e/:
 *
 *   E2E_NO_RESET=true E2E_FULL_RESET=false npx wdio run \
 *     wdio.android.local.conf.ts \
 *     --spec specs/diagnostics/api-docs-voice-integration.spec.ts
 *
 * A test without its settings is skipped:
 * - Server: a build with the Local API server switched on, and
 *   `adb forward tcp:8080 tcp:8080`. MIMIR_API_BASE_URL is
 *   http://127.0.0.1:8080/v1 and MIMIR_API_KEY the key of the server. No build
 *   has the switch of the server and the document chat yet: `EXTENDED_UI`
 *   shows the switch, and without it there is the chat.
 * - Voice: an installed dictation model. MIMIR_SAY_COMMAND is a program that
 *   says its argument aloud next to the phone, for example `say` or `espeak`.
 */
describe('Local API server, documents and voice together', () => {
  const tap = async (selector: string) => {
    const element = await driver.$(selector);
    await element.waitForDisplayed();
    await element.click();
  };

  /** In a new chat: the last one still shows the source of its answer. */
  const startQuestion = async () => {
    await tap(byExactTestId('new-chat'));
    await tap(byExactTestId('documents-ask'));
    const asked = await driver.$(byExactTestId('asked-documents'));
    await asked.waitForDisplayed();
  };

  /** The answer names its source, and the source opens the right place. */
  const expectSource = async () => {
    const sources = await driver.$(byExactTestId('answer-sources'));
    await sources.waitForDisplayed({timeout: TIMEOUTS.inference});
    // The answer itself: the row of its source has [1] too, and the name in it
    // can have the number.
    const answer = await driver.$(
      '//*[contains(@text, "740") and contains(@text, "[")]' +
        '[not(ancestor::*[@resource-id="answer-sources"])]',
    );
    expect(await answer.isExisting()).toBe(true);
    // Any number: the question went to all documents, and the one of the run
    // before has the same text. Only a source that the answer names has a row.
    await tap(byTestId('answer-source-'));
    // In the text of the document: the answer can repeat the fact.
    const place = await driver.$(
      byExactTestId('document-text') + byPartialText(FACT),
    );
    await place.waitForDisplayed();
    await driver.back();
  };

  const requestAnswer = () =>
    fetch(`${MIMIR_API_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MIMIR_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [{role: 'user', content: 'Name a color.'}],
        max_tokens: 16,
      }),
    });

  before(async () => {
    await driver.pushFile(
      `/sdcard/Download/${NAME}.txt`,
      Buffer.from(`Workshop notes\n\n${FACT}`).toString('base64'),
    );
    await tap(byExactTestId('menu-button'));
    await tap(byExactTestId('drawer-item-documents'));
    await tap(byExactTestId('documents-add'));
    // The file picker of Android.
    await tap(byPartialText(NAME));
    // The row opens the document once it is ready for questions.
    const ready = await driver.$(withinTestIdPrefix('open-document-', NAME));
    await ready.waitForDisplayed({timeout: TIMEOUTS.inference});
    await driver.back();
  });

  it('answers requests of the server after an answer about a document', async function () {
    if (!MIMIR_API_BASE_URL || !MIMIR_API_KEY) {
      this.skip();
    }
    await startQuestion();
    const input = await driver.$(byExactTestId('chat-input'));
    await input.setValue(QUESTION);
    await tap(byExactTestId('send-button'));
    const requests = Array.from({length: MAX_REQUESTS + 1}, requestAnswer);

    await expectSource();
    const responses = await Promise.all(requests);
    const refused = responses.filter(({status}) => status === 429);
    expect(refused).toHaveLength(1);
    expect(refused[0].headers.get('retry-after')).toBe('5');
    const answered = responses.filter(({status}) => status === 200);
    expect(answered).toHaveLength(MAX_REQUESTS);
    for (const response of answered) {
      // Nothing of the document gets into the answers of the server.
      expect(await response.text()).not.toContain('740');
    }
  });

  it('answers a spoken question from a document and frees the microphone', async function () {
    if (!MIMIR_SAY_COMMAND) {
      return this.skip();
    }
    await startQuestion();
    await tap(byExactTestId('mic-button'));
    const recording = await driver.$(byExactTestId('voice-recording-bar'));
    await recording.waitForDisplayed();
    execFileSync(MIMIR_SAY_COMMAND, [QUESTION]);
    await tap(byExactTestId('voice-stop-button'));
    // It makes room for the message field once the speech is text.
    await recording.waitForDisplayed({
      reverse: true,
      timeout: TIMEOUTS.inference,
    });
    const input = await driver.$(byExactTestId('chat-input'));
    expect((await input.getText()).toLowerCase()).toContain('pump');
    await tap(byExactTestId('send-button'));

    await expectSource();
    const microphone = await driver.$(byExactTestId('mic-button'));
    await microphone.waitForDisplayed();
  });
});
