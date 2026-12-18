// Messages between the viewer page and the PDF worker. Places on a page are in
// PDF points from the top left corner of the page as it is shown.

/** Page size in PDF points (1/72 inch), after the page's rotation. */
export type PageSize = { width: number; height: number };
export type Point = [x: number, y: number];
export type Rect = [x0: number, y0: number, x1: number, y1: number];

/** What a document's maker can deny to someone who opened it without the owner password. */
export type Permission = 'print' | 'print-hq' | 'copy' | 'annotate' | 'form' | 'assemble';
/**
 * How far the open document lets the viewer go. Nothing is denied when the
 * document is not encrypted or the owner password was given.
 */
export type Access = { encrypted: boolean; owner: boolean; denied: Permission[] };

/** An open document: its pages and what its permissions allow. */
export type Opened = { ok: true; pages: PageSize[]; access: Access };
/**
 * A locked document answers 'password' and stays open for it, and answers
 * 'password' again to a password that does not fit.
 */
export type OpenResult = Opened | { ok: false; reason: 'password' | 'broken' };

/** A place in the document: a page and, when the PDF gives one, a height on it. */
export type Target = { page: number; y: number | null };
/** Where a link or an outline entry leads: a place in the document, or a web address. */
export type Destination = { target: Target | null; uri: string | null };
export type OutlineNode = Destination & { title: string; open: boolean; children: OutlineNode[] };
export type PageLink = Destination & { rect: Rect };

export type FindOptions = { matchCase: boolean; wholeWord: boolean };
/** One match on a page, with the words before and after it on its line. */
export type FindHit = { rect: Rect; before: string; match: string; after: string };
export type SelectMode = 'chars' | 'words' | 'lines';
export type Selection = { rects: Rect[]; text: string };

/** Every request the worker answers: what it is sent with and what it answers with. */
export type Calls = {
  open: { args: { data: ArrayBuffer }; result: OpenResult };
  password: { args: { password: string }; result: OpenResult };
  /** Lifts every permission with the owner password; any other password leaves `owner` false. */
  unlock: { args: { password: string }; result: Access };
  render: { args: { page: number; scale: number }; result: ImageBitmap };
  outline: { args: Record<string, never>; result: OutlineNode[] };
  links: { args: { page: number }; result: PageLink[] };
  find: { args: { page: number; needle: string; options: FindOptions }; result: FindHit[] };
  select: { args: { page: number; from: Point; to: Point; mode: SelectMode }; result: Selection };
};
export type CallName = keyof Calls;

/**
 * `doc` numbers the documents the viewer opened. A request about any other
 * document than the one the worker opened last is refused, so an answer can
 * never be drawn over the wrong document.
 */
export type WorkerRequest = { [K in CallName]: { id: number; doc: number; type: K } & Calls[K]['args'] }[CallName];

export type WorkerReply =
  | { type: 'ready' }
  | { type: 'reply'; id: number; result: unknown }
  | { type: 'reply'; id: number; error: string };
