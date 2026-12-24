/**
 * Scanned PDF: the phone reads the text in the pictures of its pages. An answer
 * names the page it came from, and a tap on that source opens the read text.
 *
 * Android only. It downloads the recommended chat model and the search model,
 * and picks the document in the file picker of the phone.
 *
 * Usage:
 *   yarn e2e:android --spec scanned-pdf-ocr --skip-build
 */

import * as fs from 'fs';
import * as path from 'path';
import {expect} from '@wdio/globals';

import {TIMEOUTS} from '../../fixtures/models';
import qa from '../../fixtures/rag/qa.json';
import {
  byExactTestId,
  byPartialText,
  byText,
  withinTestIdPrefix,
} from '../../helpers/selectors';

declare const driver: WebdriverIO.Browser;

const MODEL_DOWNLOAD_MS = 20 * 60 * 1000;
// Pages 1 to 3 of handbook.pdf as pictures, without any typed text.
const FILE = 'handbook-scan.pdf';
// Its answer stands on 1 page only.
const {question, expectedPages, expectedSnippets} = qa.questions.find(
  ({id}) => id === 'handbook-02',
)!;

const shown = async (selector: string, timeout: number = TIMEOUTS.element) => {
  const element = driver.$(selector);
  await element.waitForDisplayed({timeout});
  return element;
};
const tap = async (selector: string, timeout?: number) =>
  (await shown(selector, timeout)).click();

describe('Scanned PDF', function () {
  this.timeout(2 * MODEL_DOWNLOAD_MS);

  before(async () => {
    const file = path.join(__dirname, '../../fixtures/rag/scans', FILE);
    await driver.pushFile(
      `/sdcard/Download/${FILE}`,
      fs.readFileSync(file).toString('base64'),
    );
    await tap(byExactTestId('download-and-start'), TIMEOUTS.appReady);
    await shown(byExactTestId('chat-input'), MODEL_DOWNLOAD_MS);
  });

  it('reads the pages of a scan', async () => {
    await tap(byExactTestId('menu-button'));
    await tap(byExactTestId('drawer-item-documents'));
    await tap(byExactTestId('search-model-download'));
    await tap(byExactTestId('documents-add'), MODEL_DOWNLOAD_MS);
    await tap(byText(FILE));
    await shown(
      withinTestIdPrefix('open-document-', 'Ready'),
      TIMEOUTS.inference,
    );
  });

  it('cites the right page and opens it', async () => {
    await driver.back();
    await tap(byExactTestId('documents-ask'));
    await shown(byExactTestId('asked-documents'));
    await (await shown(byExactTestId('chat-input'))).setValue(question);
    await tap(byExactTestId('send-button'));

    await shown(byExactTestId('answer-sources'), TIMEOUTS.inference);
    await tap(byPartialText(`handbook-scan · page ${expectedPages[0]}`));
    await shown(byExactTestId('document-text'));
    await shown(byText(`Page ${expectedPages[0]} of 3`));
    const text = await driver.$(byPartialText(expectedSnippets![0]));
    expect(await text.isExisting()).toBe(true);
  });
});
