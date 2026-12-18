// 고른 글 번역: the text selected on a page, translated by Chrome's built-in
// Translator API after its Language Detector API tells the language: Korean
// goes into English, any other language into Korean. Both run on this device,
// and the text goes to no one else. A model Chrome has not downloaded yet is
// downloaded only when 「내려받기」 is pressed. A browser without the APIs, or a
// device Chrome cannot run them on, gets the button and the menu row greyed,
// and a document that denies copying gets them locked as 인쇄 does (S15);
// pressing them says why.
import { showToast } from './dom.ts';

/** Language codes as names in Korean: en → 영어. */
const names = new Intl.DisplayNames(['ko'], { type: 'language' });

/** The language a text in `source` is translated into: English for Korean, Korean for any other. */
export const targetOf = (source: string) => (source.split('-')[0] === 'ko' ? 'en' : 'ko');

/** The selected text on one line: a page breaks its lines at its edge, not where a sentence ends. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

const NO_API = '이 브라우저에는 번역 기능이 없습니다. 크롬 138 이상에서 쓸 수 있습니다.';
const NO_DEVICE = '이 기기에서는 크롬의 번역 기능을 쓸 수 없습니다. 기기가 지원하지 않거나 관리자가 막아 두었을 수 있습니다.';

/**
 * Why this browser cannot translate, '' when it can. One pair stands for the
 * others: until a pair is used, Chrome says each pair it can translate needs
 * downloading.
 */
async function whyNot(): Promise<string> {
  if (!('Translator' in self && 'LanguageDetector' in self)) return NO_API;
  const states = await Promise.all([LanguageDetector.availability(), Translator.availability({ sourceLanguage: 'en', targetLanguage: 'ko' })]).catch((): ModelAvailability[] => ['unavailable']);
  return states.includes('unavailable') ? NO_DEVICE : '';
}

export type TranslationParts = {
  button: HTMLElement;
  /** The small lock on the button. */
  lock: Element;
  /** The row of the 「더 보기」 menu. */
  item: Element;
  card: HTMLElement;
  head: HTMLElement;
  /** A line on what is going on, or why not. */
  note: HTMLElement;
  out: HTMLTextAreaElement;
  acts: HTMLElement;
  copy: HTMLButtonElement;
  download: HTMLButtonElement;
};

export class Translation {
  private readonly parts: TranslationParts;
  private readonly selected: () => string;
  private readonly mayCopy: () => boolean;
  private copyable = true;
  /** Why the device cannot translate, '' when it can. */
  private why = '';
  /** The text the card is about. */
  private text = '';
  /** Stops the work for the text before, when another starts or the document goes. */
  private abort = new AbortController();
  private detector: LanguageDetector | null = null;
  /** The translator made last, kept for the next text in the same languages. */
  private translator: { pair: string; model: Translator } | null = null;

  /**
   * `selected` gives the text selected on the page, '' for none; `mayCopy`
   * answers whether the document lets its text be copied, and says why not
   * when it does not.
   */
  constructor(parts: TranslationParts, selected: () => string, mayCopy: () => boolean) {
    this.parts = parts;
    this.selected = selected;
    this.mayCopy = mayCopy;
    parts.button.addEventListener('click', () => void this.run());
    parts.download.addEventListener('click', () => void this.translate(true));
    parts.copy.addEventListener('click', () => {
      void navigator.clipboard.writeText(parts.out.value).then(
        () => showToast('번역한 글을 복사했습니다.'),
        () => showToast('번역한 글을 복사하지 못했습니다.'),
      );
    });
    void whyNot().then((why) => this.setWhy(why));
  }

  /** Locks the button and the menu row while the document denies copying. */
  setCopyable(copyable: boolean): void {
    this.copyable = copyable;
    this.mark();
  }

  /** Translates the text selected, or says why it cannot. */
  async run(): Promise<void> {
    if (!this.mayCopy()) return;
    this.setWhy(await whyNot()); // asked again: a model busy elsewhere may have come free
    if (this.why) return showToast(this.why);
    const text = oneLine(this.selected());
    if (!text) return showToast('번역할 글을 먼저 끌어서 골라 주세요.');
    this.text = text;
    await this.translate(false);
  }

  /** Stops the work and hides the card, as the document goes. */
  close(): void {
    this.abort.abort();
    this.parts.card.togglePopover(false);
  }

  private setWhy(why: string): void {
    this.why = why;
    this.mark();
  }

  /** Greys the button and the menu row, with a lock when the document denies copying. */
  private mark(): void {
    const { button, lock, item } = this.parts;
    for (const control of [button, item]) control.setAttribute('aria-disabled', String(!this.copyable || this.why !== ''));
    button.title = !this.copyable ? '고른 글 번역 (권한 없음)' : this.why ? '고른 글 번역 (쓸 수 없음)' : '고른 글 번역';
    lock.toggleAttribute('hidden', this.copyable);
  }

  /**
   * Tells the language of the text and translates it with the models on the
   * device. A model Chrome has to download first is downloaded when
   * `download` says so, as 「내려받기」 was pressed, and offered otherwise.
   */
  private async translate(download: boolean): Promise<void> {
    this.abort.abort();
    const { signal } = (this.abort = new AbortController());
    let head = '번역';
    /** Whether a model in `state` may be made now; when it may not, the card says why, or offers to download it. */
    const may = (state: ModelAvailability, why: string, offer: string): boolean => {
      signal.throwIfAborted();
      if (state === 'unavailable') this.show(head, why);
      else if (state !== 'available' && !download) this.show(head, `${offer} 「내려받기」를 누르면 크롬이 모델을 받습니다. 받은 모델은 이 기기 안에서 씁니다.`, '', true);
      else return true;
      return false;
    };
    /**
     * Makes a model, showing how far its download has got. The signal stays out
     * of it, so that giving up this text cannot take down a model kept for the
     * next; a model made after this text was given up goes with it.
     */
    const make = async <T extends { destroy(): void }>(create: (options: ModelCreateOptions) => Promise<T>): Promise<T> => {
      const model = await create({
        monitor: (monitor) =>
          monitor.addEventListener('downloadprogress', ({ loaded }) => {
            if (!signal.aborted) this.parts.note.textContent = loaded < 1 ? `모델을 받는 중… ${Math.round(loaded * 100)}%` : '모델을 준비하는 중…';
          }),
      });
      if (signal.aborted) model.destroy();
      signal.throwIfAborted();
      return model;
    };
    this.show(head, '번역하는 중…');
    try {
      if (!this.detector) {
        if (!may(await LanguageDetector.availability(), NO_DEVICE, '글의 언어를 알아내는 모델이 이 기기에 아직 없습니다.')) return;
        this.detector = await make((options) => LanguageDetector.create(options));
      }
      const [likeliest] = await this.detector.detect(this.text, { signal });
      const source = likeliest?.detectedLanguage ?? 'und';
      if (source === 'und') return this.show(head, '고른 글이 어느 언어인지 알아내지 못했습니다. 더 길게 골라 보세요.');
      const languages = { sourceLanguage: source, targetLanguage: targetOf(source) };
      head = `${names.of(source)} → ${names.of(languages.targetLanguage)}`;
      const pair = `${source} ${languages.targetLanguage}`;
      if (!this.translator || this.translator.pair !== pair) {
        if (!may(await Translator.availability(languages), `「${head}」 번역은 이 기기의 크롬에서 쓸 수 없습니다.`, `「${head}」 번역 모델이 이 기기에 아직 없습니다.`)) return;
        const model = await make((options) => Translator.create({ ...languages, ...options }));
        this.translator?.model.destroy();
        this.translator = { pair, model };
      }
      this.show(head, '', await this.translator.model.translate(this.text, { signal }));
    } catch (error) {
      if (signal.aborted) return;
      const { name } = error as DOMException;
      // the press of 「내려받기」 counts for a few seconds only; a second model may need one more
      if (name === 'NotAllowedError' && download) return this.translate(false);
      this.show(head, name === 'QuotaExceededError' ? '고른 글이 길어 한 번에 번역하지 못합니다. 더 짧게 골라 주세요.' : '번역하지 못했습니다. 다시 해 보세요.');
    }
  }

  /** Opens the card with its title, a line on what is going on, and the translation or the 「내려받기」 button. */
  private show(title: string, line: string, translated = '', offer = false): void {
    const { card, head, note, out, acts, copy, download } = this.parts;
    head.textContent = title;
    note.textContent = line;
    note.hidden = !line;
    out.value = translated;
    out.hidden = copy.hidden = !translated;
    download.hidden = !offer;
    acts.hidden = !translated && !offer;
    card.togglePopover(true);
  }
}
