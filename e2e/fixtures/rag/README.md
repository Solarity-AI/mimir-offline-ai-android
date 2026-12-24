# Document search eval set

3 PDF files and 30 questions that measure whether the document search finds the right page. The gate: for at least 80% of the questions, 1 of the 6 parts the search returns is from an expected page (`recall@6 >= 0.8`).

| File                    | Content                                     | Pages | Source                      |
| ----------------------- | ------------------------------------------- | ----- | --------------------------- |
| `handbook.pdf`          | Owner handbook of a cargo bike              | 8     | Written for this repository |
| `technical-manual.pdf`  | Technical manual of a weather station       | 8     | Written for this repository |
| `financial-summary.pdf` | Yearly financial summary of a ferry company | 8     | Written for this repository |

The products, companies and numbers are made up. The files have the same license as this repository. Their text is not compressed, so a test can read it without a PDF library.

## `scans/handbook-scan.pdf`

Pages 1 to 3 of `handbook.pdf` as slightly tilted, blurred and noisy pictures, without any typed text. It is not part of the eval set: `e2e/specs/features/scanned-pdf-ocr.spec.ts` uses it to check that the phone reads scanned pages and cites the right one.

## `qa.json`

`questions` holds 10 questions per file:

| Field              | Meaning                                                          |
| ------------------ | ---------------------------------------------------------------- |
| `id`               | Unique name of the question                                      |
| `doc`              | The PDF file with the answer                                     |
| `question`         | What a user would ask, often in other words than the document    |
| `expectedPages`    | The pages with the answer, from 1. Any 1 of them counts as a hit |
| `expectedSnippets` | Optional: words of the answer that stand on every expected page  |

## Run it

`yarn jest src/services/rag/__tests__/evalRecall.test.ts` checks the files and the scorer, and runs the questions through the app's own chunking and ranking with a simple word match in place of the embedding model. It says nothing about the quality of the embedding model.

To measure the real search on a device, import the 3 files and give `evaluateRecallAtK` (`src/services/rag/evalRecall.ts`) a retriever that calls `retrieveChunks` for all 3 documents and returns the file name as `docId`. No device run calls it yet: the document import of #32 has to exist first.
