// Chrome's built-in Translator and Language Detector APIs (Chrome 138), which
// TypeScript's DOM types leave out, as they are not web standards yet. Only
// the parts the viewer uses.

/** Whether a model can be used: not at all, after Chrome downloads it, while it downloads, or at once. */
type ModelAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

/** Tells how far the download of a model has got, as `loaded` from 0 to 1. */
interface CreateMonitor extends EventTarget {
  addEventListener(type: 'downloadprogress', listener: (event: ProgressEvent) => void): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
}

interface ModelCreateOptions {
  signal?: AbortSignal;
  monitor?: (monitor: CreateMonitor) => void;
}

interface TranslatorLanguages {
  sourceLanguage: string;
  targetLanguage: string;
}

interface Translator {
  translate(input: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}

declare var Translator: {
  availability(languages: TranslatorLanguages): Promise<ModelAvailability>;
  create(options: TranslatorLanguages & ModelCreateOptions): Promise<Translator>;
};

interface LanguageDetector {
  /** The languages the input may be in, the likeliest first; `und` when it cannot tell. */
  detect(input: string, options?: { signal?: AbortSignal }): Promise<{ detectedLanguage: string; confidence: number }[]>;
  destroy(): void;
}

declare var LanguageDetector: {
  availability(): Promise<ModelAvailability>;
  create(options?: ModelCreateOptions): Promise<LanguageDetector>;
};
