// PDFs made with mupdf for the tests. No real document is used.
import * as mupdf from 'mupdf';

export type PageSpec = { width: number; height: number; rotate?: mupdf.Rotate };

const A4: PageSpec = { width: 595, height: 842 };

/** Escapes text for a PDF string literal. */
const pdfString = (text: string) => `(${text.replace(/[\\()]/g, '\\$&')})`;

/** Builds a PDF with one page per spec; `draw` gives each page's content stream. */
function makePdf(pages: PageSpec[], draw: (index: number, page: PageSpec) => string, saveOptions = ''): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument();
  try {
    const fonts = { F1: doc.addSimpleFont(new mupdf.Font('Helvetica')), F2: doc.addSimpleFont(new mupdf.Font('Helvetica-Bold')) };
    pages.forEach((page, i) => {
      doc.insertPage(-1, doc.addPage([0, 0, page.width, page.height], page.rotate ?? 0, { Font: fonts }, draw(i, page)));
    });
    const buffer = doc.saveToBuffer(saveOptions);
    try {
      return buffer.asUint8Array().slice();
    } finally {
      buffer.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/**
 * Pages with a blue square from (100, 100) to (300, 300) in PDF space, whose
 * origin is the bottom left, and the page number in the top left corner.
 */
export function squaresPdf(pages: PageSpec[] = [A4, { width: 842, height: 595 }], saveOptions = ''): Uint8Array<ArrayBuffer> {
  return makePdf(pages, (i, { height }) => `0 0 1 rg 100 100 200 200 re f BT /F1 24 Tf 72 ${height - 72} Td ${pdfString(`Page ${i + 1}`)} Tj ET`, saveOptions);
}

const SECTIONS = ['Getting started', 'Soil and compost', 'Watering', 'Crops by season', 'Tools', 'Pests', 'Harvest', 'Notes'];
const SENTENCES = [
  'A single planter box on a balcony is enough to start a small vegetable garden.',
  'Look for a spot that gets more than four hours of sunlight a day.',
  'Use pots that drain well and fill them with light, loose soil.',
  'Vegetable peels can go back into the soil as compost.',
  'Water in the morning so the leaves dry before the evening.',
  'Leafy greens grow well even where the sun only reaches in the morning.',
];

/** A text document of `count` A4 pages that looks like a short guide, for screen checks. */
export function bookletPdf(count = 3): Uint8Array<ArrayBuffer> {
  return makePdf(Array.from({ length: count }, () => A4), (i, { width, height }) => {
    const title = i === 0 ? 'Urban Garden Guide' : SECTIONS[i % SECTIONS.length];
    const lines = Array.from({ length: 34 }, (_, k) => SENTENCES[(i + k) % SENTENCES.length]);
    return [
      `BT /F2 ${i === 0 ? 24 : 16} Tf 72 ${height - 90} Td ${pdfString(title)} Tj ET`,
      `0.55 g BT /F1 11 Tf 72 ${height - 112} Td ${pdfString('Growing vegetables on a balcony or rooftop - sample document')} Tj ET`,
      `0.17 g BT /F1 11 Tf 16 TL 72 ${height - 150} Td ${lines.map((line, k) => `${pdfString(line)} ${k ? "'" : 'Tj'}`).join(' ')} ET`,
      `0.55 g BT /F1 9 Tf ${width / 2 - 3} 36 Td ${pdfString(String(i + 1))} Tj ET`,
    ].join('\n');
  });
}

/** Bytes that are not a PDF. */
export const notPdf = (): Uint8Array<ArrayBuffer> => new TextEncoder().encode('This is a text file, not a PDF.\n');
