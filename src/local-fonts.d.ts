// Local Font Access (Chrome 103), which TypeScript's DOM types leave out, as
// it is not a web standard yet. Only the parts the viewer uses.

/** A font of this computer: its names, and its file. */
interface FontData {
  readonly postscriptName: string;
  readonly fullName: string;
  readonly family: string;
  readonly style: string;
  blob(): Promise<Blob>;
}

interface Window {
  /** The fonts of this computer, or those of `postscriptNames`; Chrome asks the first time whether the page may see them, and gives none when it may not. */
  queryLocalFonts?(options?: { postscriptNames?: string[] }): Promise<FontData[]>;
}
