import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

export interface DocumentTextPage {
  /** 1-based page number in the source document. */
  page: number;
  /** Empty when no text was found, not even in the picture of a scanned PDF page. */
  text: string;
}

export interface Spec extends TurboModule {
  /**
   * The text of each page of a PDF or DOCX file, read offline in the background.
   * Rejects with one of the `E_DOCUMENT_…` codes in `services/rag/documentText.ts`.
   */
  extractPages(filePath: string, mimeType: string): Promise<DocumentTextPage[]>;
  /** Ends the reading of this file early; its `extractPages` then rejects. */
  stopReading(filePath: string): void;
}

// Only load the module on Android
export default Platform.OS === 'android'
  ? TurboModuleRegistry.getEnforcing<Spec>('DocumentTextModule')
  : (null as any as Spec);
