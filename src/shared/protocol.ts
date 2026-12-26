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

/** Whether `feature` is left allowed. Annotating takes in filling forms, which the form permission allows on its own. */
export function allows(denied: readonly Permission[], feature: Permission): boolean {
  return feature === 'form' ? !denied.includes('annotate') || !denied.includes('form') : !denied.includes(feature);
}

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

/** Red, green and blue from 0 to 1, as a PDF keeps colors. */
export type Color = [r: number, g: number, b: number];
export type MarkKind = 'Highlight' | 'Underline' | 'StrikeOut';
/** A rectangle, an ellipse, or a line with an arrow at its end. */
export type ShapeKind = 'Square' | 'Circle' | 'Line';
/** Size of a note's icon, in points: mupdf draws it this size, whatever its rectangle. */
export const NOTE_SIZE = 16;

/** A font of this computer a text box is written in (글꼴): its PostScript name, and the name shown, as the computer gives it. */
export type Font = { name: string; label: string };
/**
 * Whether a font of this computer may go into a PDF: `whole` when its maker
 * lets it in only whole, not cut to the letters used, and `made` the font file
 * used when it is not the one given, which held other weights too; refused when
 * its maker keeps it out of documents, or when it cannot be read.
 */
export type FontCheck = { ok: true; whole: boolean; made?: Uint8Array<ArrayBuffer> } | { ok: false; reason: 'restricted' | 'broken' };

/** A picture put on a page (그림 넣기): its PDF image object, its size in points before it turns, and how far it turns clockwise, in degrees. */
export type Picture = { source: number; width: number; height: number; angle: number };

/** An annotation on a page: a note, a mark on text, a text box, a shape or a drawing. */
export type Annot = {
  /** Its PDF object number, which names it in a change. */
  ref: number;
  /** Its PDF subtype, as 'Highlight' or 'Text'. */
  kind: string;
  rect: Rect;
  /** Where a click picks it: a box for each marked line of a text mark, else `rect`. */
  areas: Rect[];
  color: Color | null;
  contents: string;
  /** Font size in points of a text box; 0 for the others. */
  size: number;
  /** When it was last changed, in ms since 1970; 0 when the PDF does not say. */
  modified: number;
  /** False for kinds the viewer only shows, and for annotations their maker locked. */
  editable: boolean;
  /**
   * What a drag does to it once picked: nothing to a mark on text, which
   * stays on its text; it moves a note, whose icon keeps its size; it moves
   * the others, or stretches them by a corner.
   */
  drag: 'none' | 'move' | 'stretch';
  /** Line width in points of a drawing or a shape; 0 for kinds without lines. */
  width: number;
  /** How many lines a drawing has; 0 for the other kinds. */
  strokes: number;
  /** The picture a picture put in by the viewer shows; `rect` is the box around it as it turns. */
  picture?: Picture;
  /** The lines of a drawing the viewer edits, each the places it passes through, near which a press in 보기 picks it; in what lies on a page only. */
  lines?: Point[][];
  /** The font of this computer a text box is written in; none for the default font. */
  font?: Font;
};

/** A box of a form field that can be filled in. */
export type Field = {
  ref: number;
  kind: 'text' | 'checkbox' | 'radiobutton' | 'combobox' | 'listbox';
  rect: Rect;
  /** What the field says, for screen readers. */
  label: string;
  value: string;
  /** Whether a check box or radio button is on. */
  on: boolean;
  /** What a list shows for each of its options; a PDF may keep another value for one. */
  options: string[];
  /** The options picked, by their place in `options`. */
  picked: number[];
  /** Whether more than one option can be picked. */
  multiple: boolean;
  multiline: boolean;
  password: boolean;
  /** Most characters a text field takes; 0 for no limit. */
  maxLength: number;
  /** Font size in points; 0 lets the box decide. */
  size: number;
};

/** What lies on a page over its content. */
export type Overlay = { annots: Annot[]; fields: Field[] };

/** One change to the document, which one undo takes back. */
export type Change =
  | { op: 'mark'; page: number; kind: MarkKind; rects: Rect[]; color: Color }
  | { op: 'note'; page: number; at: Point; color: Color; contents: string }
  /** A text box, in `font` or without one in the default font. */
  | { op: 'text'; page: number; rect: Rect; color: Color; size: number; contents: string; font?: Font }
  | { op: 'shape'; page: number; kind: ShapeKind; from: Point; to: Point; color: Color }
  /**
   * Pen or highlighter lines, each the places it passes through: a new
   * drawing, or more lines of drawing `ref`, which keeps its own color and width.
   */
  | { op: 'ink'; page: number; strokes: Point[][]; color: Color; width: number; opacity: number; ref?: number }
  /**
   * An eraser `radius` points wide drawn along `path` over the page's
   * drawings: it takes away every line it touches, or with `part` only what it passes over.
   */
  | { op: 'erase'; page: number; path: Point[]; radius: number; part: boolean }
  /** Line width in points of a drawing or a shape. */
  | { op: 'width'; page: number; ref: number; width: number }
  /** Moves or resizes an annotation so that it fills `rect`; a text box grows down to the lines of its text. */
  | { op: 'move'; page: number; ref: number; rect: Rect }
  | { op: 'color'; page: number; ref: number; color: Color }
  /**
   * New text for a note or a text box; a text box also takes the `rect` the
   * text fits in, a new font `size` in points, and a new `font`, null for the default font.
   */
  | { op: 'contents'; page: number; ref: number; contents: string; rect?: Rect; size?: number; font?: Font | null }
  | { op: 'delete'; page: number; ref: number }
  /**
   * A picture (그림 넣기) from the bytes of an image file, or again from the
   * image object `source` of one cut before; `rect` is its box before it
   * turns `angle` degrees clockwise about its middle.
   */
  | { op: 'image'; page: number; rect: Rect; angle: number; data?: ArrayBuffer; source?: number }
  /** Turns a picture about its middle to `angle` degrees clockwise; a drawing, which keeps no angle, turns about its middle by `angle` degrees. */
  | { op: 'turn'; page: number; ref: number; angle: number }
  /** A text field's text, or the options picked in a list, by their place. */
  | { op: 'field'; page: number; ref: number; value: string | number[] }
  /** Turns a check box or radio button on or off. */
  | { op: 'toggle'; page: number; ref: number };

/** Whether there is something to undo or redo, and whether the document differs from the file. */
export type History = { undo: boolean; redo: boolean; dirty: boolean };
/**
 * What a text box in a font of this computer had to do without: `missing`
 * letters the font lacks, which another font drew; or the font itself, which
 * this computer lacks (`lost`, the name shown), so the text box went to the default font.
 */
export type FontNotice = { missing: number } | { lost: string };
/**
 * What a change, an undo or a redo did: the pages to draw again, and the
 * history; a change also names the annotation it made, or the drawing it
 * added lines to, and what a text box had to do without. A change of the
 * pages themselves gives every page's size instead.
 */
export type Edited = { pages: number[]; history: History; ref?: number; sizes?: PageSize[]; notice?: FontNotice };

/** A change of the pages themselves. Places between pages count from 0, before the first page. */
export type PageEdit =
  | { op: 'blank'; at: number }
  | { op: 'delete'; pages: number[] }
  /** A quarter turn clockwise. */
  | { op: 'rotate'; pages: number[] }
  /** Puts `pages`, in their order, at the place `to`, counted before they move. */
  | { op: 'move'; pages: number[]; to: number };
/**
 * What putting in the pages of another PDF did. It asks for the file's open
 * password with `password`, and for its owner password with `denied`, when
 * the file does not allow copying.
 */
export type Inserted = (Edited & { ok: true; count: number; whole: boolean }) | { ok: false; reason: 'password' | 'denied' | 'broken' };

/** What a new lock lets someone without the owner password do: a permission, or changing the content itself. */
export type Grant = Permission | 'edit';
export const GRANTS: Grant[] = ['print', 'print-hq', 'copy', 'annotate', 'form', 'assemble', 'edit'];
/** New passwords, put on with AES-256: the open password ('' for none), the owner password, and what is granted without it. */
export type Lock = { user: string; owner: string; allow: Grant[] };
/** What a save does to the file's passwords: keeps them, takes them off, or puts a new lock on. */
export type Security = 'keep' | 'none' | Lock;
/** The passwords of a file, never the passwords themselves: whether it has any, whether it asks for one to open, and what it grants without the owner password. */
export type FileLock = { encrypted: boolean; open: boolean; allow: Grant[] };
/** The file's passwords; those the next save puts on in their place, null for none set; and whether they may be changed: by the owner of a locked file only. */
export type Locks = { file: FileLock; next: FileLock | null; changeable: boolean };
/** What writing a save did: the history, which now counts from it, and the file's passwords. */
export type Committed = { history: History; lock: FileLock };
/** The changes since the last save: the names of their steps in order, when none of them was undone past it; whether new passwords wait for the next save; and whether the document is signed electronically, which a save undoes. */
export type Unsaved = { steps: string[] | null; passwords: boolean; signed: boolean };
/** An annotation as the 주석 list shows it (S5), with the text it holds or marks. */
export type Listed = Annot & { text: string };

/** Every request the worker answers: what it is sent with and what it answers with. */
export type Calls = {
  /** `base` is the file a document kept in this browser (임시 보관) was made from, which saves start from. */
  open: { args: { data: ArrayBuffer; base?: ArrayBuffer }; result: OpenResult };
  password: { args: { password: string }; result: OpenResult };
  /** Lifts every permission with the owner password; any other password leaves `owner` false. */
  unlock: { args: { password: string }; result: Access };
  /** With `annots` false, the page without its annotations, for printing without them; with `clip`, that part of the page only (영역 캡처). */
  render: { args: { page: number; scale: number; annots?: boolean; clip?: Rect }; result: ImageBitmap };
  outline: { args: Record<string, never>; result: OutlineNode[] };
  links: { args: { page: number }; result: PageLink[] };
  find: { args: { page: number; needle: string; options: FindOptions }; result: FindHit[] };
  select: { args: { page: number; from: Point; to: Point; mode: SelectMode }; result: Selection };
  /** Whether the page has text to select and mark, unlike a page scanned as a picture. */
  hasText: { args: { page: number }; result: boolean };
  /** The changes of the pages are refused when the document's permissions do not allow assembling. */
  assemble: { args: { edit: PageEdit }; result: Edited };
  insert: { args: { at: number; data: ArrayBuffer; password: string }; result: Inserted };
  /** The bytes of a new PDF of `pages`. */
  extract: { args: { pages: number[] }; result: Uint8Array<ArrayBuffer> };
  overlay: { args: { page: number }; result: Overlay };
  /** Refused when the document's permissions do not allow the change. */
  change: { args: { change: Change }; result: Edited };
  undo: { args: { redo: boolean }; result: Edited };
  /** Gives the worker the file of font `name` of this computer, of `style` in its family (a collection holds it with others), which text boxes may then be written in. */
  font: { args: { name: string; style: string; data: ArrayBuffer }; result: FontCheck };
  /** Each page's object number, in page order; a page keeps its own through every change of the pages. */
  pageRefs: { args: Record<string, never>; result: number[] };
  list: { args: Record<string, never>; result: Listed[][] };
  /**
   * The bytes of the document as it is now. `security` null puts on the
   * passwords set with secure(), else keeps the file's; only the owner changes
   * them. `flatten` draws the annotations into the pages, for a copy only.
   */
  save: { args: { security: Security | null; flatten: boolean }; result: Uint8Array<ArrayBuffer> };
  /** The bytes of a smaller copy of the document as it is now, lossless, with the passwords the next save puts on (파일 크기 줄이기); not one to commit. */
  compress: { args: Record<string, never>; result: Uint8Array<ArrayBuffer> };
  /** Once the bytes of the last save that was not flattened are written: they are the file now, which the history and the passwords go by. */
  commit: { args: { data: ArrayBuffer }; result: Committed };
  /** The passwords the next save puts on, 'keep' for the file's own. Refused unless the owner. */
  secure: { args: { security: Security }; result: History };
  locks: { args: Record<string, never>; result: Locks };
  /** The document as it is now with the file's passwords, kept in this browser until it is saved (임시 보관). */
  snapshot: { args: Record<string, never>; result: Uint8Array<ArrayBuffer> };
  unsaved: { args: Record<string, never>; result: Unsaved };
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
