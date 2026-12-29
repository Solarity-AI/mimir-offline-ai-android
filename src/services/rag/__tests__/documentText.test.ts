import {readFileSync} from 'fs';
import {join} from 'path';

import * as RNFS from '@dr.pogodin/react-native-fs';

import {l10n} from '../../../locales';
import NativeDocumentText from '../../../specs/NativeDocumentText';
import {
  DocumentTextError,
  MAX_TEXT_FILE_BYTES,
  REASON_BY_NATIVE_CODE,
  readDocumentText,
  stopReadingDocument,
} from '../documentText';

jest.mock('../../../specs/NativeDocumentText', () => ({
  __esModule: true,
  default: {extractPages: jest.fn(), stopReading: jest.fn()},
}));

const extractPages = NativeDocumentText.extractPages as jest.Mock;
const stat = RNFS.stat as jest.Mock;
const readFile = RNFS.readFile as jest.Mock;
const texts = l10n.en.documentText;
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const textFile = (text: string, size = text.length) => {
  stat.mockResolvedValueOnce({isFile: () => true, size});
  readFile.mockResolvedValueOnce(text);
};

describe('text of a document (#28)', () => {
  beforeEach(() => {
    extractPages.mockReset();
    readFile.mockReset();
  });

  it.each(['/docs/notes.md', '/docs/NOTES.TXT', '/docs/notes.markdown'])(
    'reads %s as 1 page without the native module',
    async path => {
      textFile('\uFEFF# Title\r\n\r\nText\rEnd');
      await expect(readDocumentText(path)).resolves.toEqual({
        pages: [{page: 1, text: '# Title\n\nText\nEnd'}],
      });
      expect(readFile).toHaveBeenCalledWith(path, 'utf8');
      expect(extractPages).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['UTF-16', Buffer.from('\uFEFFŞık “ödeme”\r\n', 'utf16le')],
    [
      'UTF-16 with the high byte first',
      Buffer.from('\uFEFFŞık “ödeme”\r\n', 'utf16le').swap16(),
    ],
    [
      'the Turkish letters of Windows',
      Buffer.from('Þýk \u0093ödeme\u0094\r\n', 'latin1'),
    ],
    ['UTF-8', Buffer.from('Şık “ödeme”\r\n')],
  ])('reads a text file in %s', async (_, bytes) => {
    stat.mockResolvedValue({isFile: () => true, size: bytes.length});
    // The library decodes the same way.
    readFile.mockImplementation(async (_path: string, encoding: string) =>
      bytes.toString(encoding === 'ascii' ? 'latin1' : 'utf8'),
    );
    await expect(readDocumentText('/docs/not.txt')).resolves.toEqual({
      pages: [{page: 1, text: 'Şık “ödeme”\n'}],
    });
  });

  it('keeps the good letters of a UTF-8 file with a damaged place', async () => {
    textFile('Şık \uFFFD ödeme');
    readFile.mockResolvedValueOnce('Å\u009eÄ±k ÿ Ã¶deme');
    await expect(readDocumentText('/docs/a.txt')).resolves.toEqual({
      pages: [{page: 1, text: 'Şık \uFFFD ödeme'}],
    });
  });

  it('gives a PDF and a DOCX to the native reader', async () => {
    const pages = [
      {page: 1, text: ''},
      {page: 2, text: 'Two'},
    ];
    extractPages.mockResolvedValue(pages);
    await expect(readDocumentText('/docs/a.PDF')).resolves.toEqual({pages});
    await expect(readDocumentText('/docs/a.docx')).resolves.toEqual({pages});
    expect(extractPages.mock.calls).toEqual([
      ['/docs/a.PDF', 'application/pdf'],
      ['/docs/a.docx', DOCX],
    ]);
  });

  it('takes a file address and falls back to the type for a name without an extension', async () => {
    extractPages.mockResolvedValue([{page: 1, text: 'A'}]);
    await readDocumentText('file:///docs/my%20file.pdf');
    await readDocumentText('file:///docs/100%.pdf');
    await readDocumentText('/docs/picked', 'application/pdf');
    expect(extractPages.mock.calls.map(([path]) => path)).toEqual([
      '/docs/my file.pdf',
      '/docs/100%.pdf',
      '/docs/picked',
    ]);
  });

  it('says nothing about missing text when a page of a scan was read (#44)', async () => {
    const pages = [
      {page: 1, text: ''},
      {page: 2, text: 'Fatura'},
    ];
    extractPages.mockResolvedValue(pages);
    await expect(readDocumentText('/docs/scan.pdf')).resolves.toEqual({pages});
  });

  describe('the pages of a file that takes minutes to read', () => {
    const scan = '/docs/scan.pdf';
    const pages = [
      {page: 1, text: ''},
      {page: 2, text: 'Fatura'},
    ];
    let saved: Record<string, string>;
    const newApp = () => {
      extractPages.mockClear();
      return readDocumentText(scan);
    };

    beforeEach(() => {
      saved = {[scan]: '%PDF'};
      extractPages.mockResolvedValue(pages);
      jest.mocked(RNFS.exists).mockImplementation(async path => path in saved);
      jest.mocked(RNFS.unlink).mockImplementation(async path => {
        delete saved[path];
      });
      jest.mocked(RNFS.writeFile).mockImplementation(async (path, text) => {
        saved[path] = text;
      });
      readFile.mockImplementation(async (path: string) => {
        if (!(path in saved)) {
          throw new Error('ENOENT');
        }
        return saved[path];
      });
    });

    it('are read 1 time, for 2 callers at once and when it is opened again', async () => {
      await expect(
        Promise.all([readDocumentText(scan), readDocumentText(scan)]),
      ).resolves.toEqual([{pages}, {pages}]);
      expect(extractPages).toHaveBeenCalledTimes(1);

      await expect(newApp()).resolves.toEqual({pages});
      expect(extractPages).not.toHaveBeenCalled();
    });

    it.each([
      ['cut short', '{"version":2,"pages":[{"page":1,"te'],
      // From before scans with a stamp were read.
      ['from version 1', '{"version":1,"pages":[{"page":1,"text":"Signed"}]}'],
      ['not an array', '{"version":2,"pages":"corrupt"}'],
      ['a null page entry', '{"version":2,"pages":[null]}'],
      ['missing page text', '{"version":2,"pages":[{"page":1}]}'],
      ['non-string page text', '{"version":2,"pages":[{"page":1,"text":42}]}'],
      [
        'an invalid page number',
        '{"version":2,"pages":[{"page":0,"text":""}]}',
      ],
    ])('are read again when the saved ones are %s', async (_, text) => {
      saved[`${scan}.pages`] = text;
      await expect(newApp()).resolves.toEqual({pages});
      expect(extractPages).toHaveBeenCalledTimes(1);

      await expect(newApp()).resolves.toEqual({pages});
      expect(extractPages).not.toHaveBeenCalled();
    });

    it('are read again after an error', async () => {
      extractPages.mockRejectedValueOnce(new Error('no code'));
      await expect(readDocumentText(scan)).rejects.toMatchObject({
        reason: 'damaged',
      });
      await expect(readDocumentText(scan)).resolves.toEqual({pages});
    });

    it('are not left behind when the document is deleted in the meantime', async () => {
      extractPages.mockImplementation(async () => {
        delete saved[scan];
        return pages;
      });
      await readDocumentText(scan);
      expect(saved).toEqual({});
    });

    it('are not saved when their text is too long for the JavaScript thread', async () => {
      const long = [{page: 1, text: 'a'.repeat(MAX_TEXT_FILE_BYTES)}];
      extractPages.mockResolvedValue(long);
      await expect(readDocumentText(scan)).resolves.toEqual({pages: long});
      expect(Object.keys(saved)).toEqual([scan]);
    });

    it('are shown also when the phone has no space to save them', async () => {
      jest.spyOn(console, 'warn').mockImplementationOnce(() => {});
      jest.mocked(RNFS.writeFile).mockRejectedValueOnce(new Error('ENOSPC'));
      await expect(readDocumentText(scan)).resolves.toEqual({pages});
    });
  });

  it('stops the reader by the path that it got (#44)', () => {
    stopReadingDocument('file:///docs/my%20scan.pdf');
    expect(NativeDocumentText.stopReading).toHaveBeenCalledWith(
      '/docs/my scan.pdf',
    );
  });

  it('tells the user when no text was found, also not in the pictures', async () => {
    const pages = [
      {page: 1, text: ''},
      {page: 2, text: ' \n'},
    ];
    extractPages.mockResolvedValue(pages);
    expect(texts.noText).toMatch(/^No text found, also not in the pictures/);
    await expect(readDocumentText('/docs/scan.pdf')).resolves.toEqual({
      pages,
      notice: texts.noText,
    });
    await expect(readDocumentText('/docs/a.docx')).resolves.toEqual({
      pages,
      notice: texts.empty,
    });
    textFile('');
    await expect(readDocumentText('/docs/a.txt')).resolves.toEqual({
      pages: [{page: 1, text: ''}],
      notice: texts.empty,
    });
  });

  it('turns every native code into a reason with its own text', async () => {
    for (const [code, reason] of Object.entries(REASON_BY_NATIVE_CODE)) {
      extractPages.mockRejectedValueOnce(Object.assign(new Error('x'), {code}));
      const error = await readDocumentText('/docs/a.pdf').catch(e => e);
      expect(error).toBeInstanceOf(DocumentTextError);
      expect(error).toMatchObject({reason, message: texts[reason]});
    }
    extractPages.mockRejectedValueOnce(new Error('no code'));
    await expect(readDocumentText('/docs/a.pdf')).rejects.toMatchObject({
      reason: 'damaged',
    });
  });

  it('does not call a file damaged when the text recognition does not work', async () => {
    extractPages.mockRejectedValueOnce(
      Object.assign(new Error('x'), {code: 'E_DOCUMENT_OCR_FAILED'}),
    );
    const error = await readDocumentText('/docs/scan.pdf').catch(e => e);
    expect(error.reason).toBe('ocrFailed');
    expect(error.message).toMatch(/scanned pages.*Free some storage/);
  });

  it('knows the same codes as the Kotlin reader', () => {
    const kotlin = readFileSync(
      join(
        __dirname,
        '../../../../android/app/src/main/java/com/pocketpalai/rag/DocumentTextExtractor.kt',
      ),
      'utf8',
    );
    const codes = [...kotlin.matchAll(/"(E_DOCUMENT_\w+)"/g)].map(m => m[1]);
    expect(codes.sort()).toEqual(Object.keys(REASON_BY_NATIVE_CODE).sort());
  });

  it('refuses a file it cannot read before it opens it', async () => {
    await expect(
      readDocumentText('/docs/a.xlsx', 'application/zip'),
    ).rejects.toMatchObject({reason: 'unsupported'});
    stat.mockRejectedValueOnce(new Error('ENOENT'));
    await expect(readDocumentText('/docs/gone.md')).rejects.toMatchObject({
      reason: 'missing',
    });
    stat.mockResolvedValueOnce({
      isFile: () => true,
      size: MAX_TEXT_FILE_BYTES + 1,
    });
    await expect(readDocumentText('/docs/big.txt')).rejects.toMatchObject({
      reason: 'tooLarge',
    });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('calls a text file damaged when it is not text or cannot be read', async () => {
    textFile('PK\u0000\u0001');
    await expect(readDocumentText('/docs/a.txt')).rejects.toMatchObject({
      reason: 'damaged',
    });
    stat.mockResolvedValueOnce({isFile: () => true, size: 5});
    readFile.mockRejectedValueOnce(new Error('EIO'));
    await expect(readDocumentText('/docs/a.txt')).rejects.toMatchObject({
      reason: 'damaged',
    });
  });
});
