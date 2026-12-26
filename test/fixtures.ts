// PDFs made with mupdf for the tests. No real document is used.
import * as mupdf from 'mupdf';

export type PageSpec = { width: number; height: number; rotate?: mupdf.Rotate };

const A4: PageSpec = { width: 595, height: 842 };

/** Escapes text for a PDF string literal. */
const pdfString = (text: string) => `(${text.replace(/[\\()]/g, '\\$&')})`;

/**
 * Builds a PDF with one page per spec; `draw` gives each page's content
 * stream, and `finish` can add to the document before it is saved.
 */
function makePdf(
  pages: PageSpec[],
  draw: (index: number, page: PageSpec) => string,
  saveOptions = '',
  finish?: (doc: mupdf.PDFDocument) => void,
): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument();
  try {
    const fonts = { F1: doc.addSimpleFont(new mupdf.Font('Helvetica')), F2: doc.addSimpleFont(new mupdf.Font('Helvetica-Bold')) };
    pages.forEach((page, i) => {
      doc.insertPage(-1, doc.addPage([0, 0, page.width, page.height], page.rotate ?? 0, { Font: fonts }, draw(i, page)));
    });
    finish?.(doc);
    return saved(doc, saveOptions);
  } finally {
    doc.destroy();
  }
}

export function saved(doc: mupdf.PDFDocument, options = ''): Uint8Array<ArrayBuffer> {
  const buffer = doc.saveToBuffer(options);
  try {
    return buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
}

/**
 * Pages with a blue square from (100, 100) to (300, 300) in PDF space, whose
 * origin is the bottom left, and the page number in the top left corner.
 */
export function squaresPdf(pages: PageSpec[] = [A4, { width: 842, height: 595 }], saveOptions = ''): Uint8Array<ArrayBuffer> {
  return makePdf(pages, (i, { height }) => `0 0 1 rg 100 100 200 200 re f BT /F1 24 Tf 72 ${height - 72} Td ${pdfString(`Page ${i + 1}`)} Tj ET`, saveOptions);
}

/** A page of A4 that says 한글 각도 with its letters taken apart into vowels and consonants, as macOS writes names. */
export function apartPdf(): Uint8Array<ArrayBuffer> {
  const letters = '한글 각도'.normalize('NFD');
  const codes = [...letters].map((_, i) => String.fromCharCode(65 + i)).join('');
  return makePdf([A4], (_, { height }) => `BT /F1 24 Tf 72 ${height - 72} Td ${pdfString(codes)} Tj ET`, '', (doc) => {
    const hex = (text: string) => [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    const names = [...letters].map((letter, i) => `<${(65 + i).toString(16)}> <${hex(letter)}>`).join('\n');
    const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Apart def /CMapType 2 def\n1 begincodespacerange <00> <ff> endcodespacerange\n${letters.length} beginbfchar\n${names}\nendbfchar\nendcmap end end`;
    doc.findPage(0).get('Resources', 'Font', 'F1').put('ToUnicode', doc.addStream(map, {}));
  });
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

type OutlineEntry = { title: string; page: number; children?: OutlineEntry[] };

/** Adds an outline to `doc`; every entry leads 72 points below the top of its A4 page. */
function addOutline(doc: mupdf.PDFDocument, entries: OutlineEntry[]): void {
  const root = doc.addObject({ Type: 'Outlines' });
  root.put('Count', addEntries(doc, root, entries));
  doc.getTrailer().get('Root').put('Outlines', root);
}

/** Puts `entries` under `parent`, opened; gives how many entries that shows. */
function addEntries(doc: mupdf.PDFDocument, parent: mupdf.PDFObject, entries: OutlineEntry[]): number {
  const items = entries.map(({ title, page }) => doc.addObject({ Title: `(${title})`, Parent: parent, Dest: [doc.findPage(page), 'XYZ', 0, A4.height - 72, 0] }));
  items.forEach((item, i) => {
    if (i > 0) item.put('Prev', items[i - 1]);
    if (i < items.length - 1) item.put('Next', items[i + 1]);
  });
  parent.put('First', items[0]);
  parent.put('Last', items[items.length - 1]);
  let shown = items.length;
  entries.forEach(({ children }, i) => {
    if (!children?.length) return;
    const under = addEntries(doc, items[i], children);
    items[i].put('Count', under);
    shown += under;
  });
  return shown;
}

/** A4 pages with no text, only bars drawn where lines would be, as a page scanned into a picture has no text to select. */
export function scanPdf(count = 1): Uint8Array<ArrayBuffer> {
  return makePdf(Array.from({ length: count }, () => A4), (_, { height }) => Array.from({ length: 30 }, (_, k) => `0.35 g 72 ${height - 150 - k * 16} 420 7 re f`).join('\n'));
}

/**
 * A text document of `count` A4 pages that looks like a short guide. Its
 * outline has the first page's title with the other pages' titles under it.
 * The first page has a link to the last page over 「Go to the last page」, a web
 * link over 「www.example.org」, and a javascript: link the viewer must drop.
 * `saveOptions` can lock it, as in 'encrypt=aes-256,user-password=…'.
 */
export function bookletPdf(count = 3, saveOptions = ''): Uint8Array<ArrayBuffer> {
  const title = (i: number) => (i === 0 ? 'Urban Garden Guide' : SECTIONS[i % SECTIONS.length]);
  return makePdf(
    Array.from({ length: count }, () => A4),
    (i, { width, height }) => {
      const lines = Array.from({ length: 34 }, (_, k) => SENTENCES[(i + k) % SENTENCES.length]);
      return [
        `BT /F2 ${i === 0 ? 24 : 16} Tf 72 ${height - 90} Td ${pdfString(title(i))} Tj ET`,
        `0.55 g BT /F1 11 Tf 72 ${height - 112} Td ${pdfString('Growing vegetables on a balcony or rooftop - sample document')} Tj ET`,
        `0.17 g BT /F1 11 Tf 16 TL 72 ${height - 150} Td ${lines.map((line, k) => `${pdfString(line)} ${k ? "'" : 'Tj'}`).join(' ')} ET`,
        `0.55 g BT /F1 9 Tf ${width / 2 - 3} 36 Td ${pdfString(String(i + 1))} Tj ET`,
        i === 0 ? `0 0 0.8 rg BT /F1 11 Tf 72 60 Td ${pdfString('Go to the last page')} Tj 328 0 Td ${pdfString('www.example.org')} Tj ET` : '',
      ].join('\n');
    },
    saveOptions,
    (doc) => {
      addOutline(doc, [{ title: title(0), page: 0, children: Array.from({ length: count - 1 }, (_, k) => ({ title: title(k + 1), page: k + 1 })) }]);
      const first = doc.loadPage(0);
      try {
        // link boxes are in page space, from the top left
        for (const [rect, uri] of LINKS(count)) first.createLink(rect, uri).destroy();
      } finally {
        first.destroy();
      }
    },
  );
}

/**
 * The three-page booklet with passwords, as in mockup S15: `user` opens it
 * ('' for no open password), "owner" lifts its limits, and its maker allows
 * filling forms (256) and accessibility (512) only.
 */
export function lockedPdf(method = 'aes-256', user = 'user'): Uint8Array<ArrayBuffer> {
  return bookletPdf(3, `encrypt=${method},${user ? `user-password=${user},` : ''}owner-password=owner,permissions=768`);
}

/**
 * The booklet's first page with annotations another program made, in page
 * space from the top left: a highlight with a comment over the first body
 * line, a square its maker locked, and a stamp.
 */
export function annotatedPdf(): Uint8Array<ArrayBuffer> {
  return bookletWith(
    [
      'Highlight',
      (annot) => {
        annot.setQuadPoints([[72, 138, 300, 138, 72, 152, 300, 152]]);
        annot.setContents('Check the light first');
      },
    ],
    [
      'Square',
      (annot) => {
        annot.setRect([72, 400, 200, 450]);
        annot.setFlags(mupdf.PDFAnnotation.IS_PRINT | mupdf.PDFAnnotation.IS_LOCKED);
      },
    ],
    ['Stamp', (annot) => annot.setRect([350, 400, 540, 450])],
  );
}

/**
 * The booklet's first page with a red pen drawing another program made: two
 * lines 3 points wide across the empty space under the text, at 700 and 740
 * points from the top, from 100 to 300 points from the left.
 */
export function inkedPdf(): Uint8Array<ArrayBuffer> {
  return bookletWith([
    'Ink',
    (annot) => {
      annot.setInkList([
        [[100, 700], [300, 700]],
        [[100, 740], [300, 740]],
      ]);
      annot.setColor([1, 0, 0]);
      annot.setBorderWidth(3);
    },
  ]);
}

/**
 * The booklet's first page with a drawing of 연필, the pen of earlier
 * versions of the viewer: a dark line 2 points wide at 700 points from the
 * top, from 100 to 300 points from the left, marked as those versions marked
 * it and drawn plain, as mupdf draws it.
 */
export function pencilPdf(): Uint8Array<ArrayBuffer> {
  return bookletWith([
    'Ink',
    (annot) => {
      annot.setInkList([[[100, 700], [300, 700]]]);
      annot.setColor([0.2, 0.2, 0.2]);
      annot.setBorderWidth(2);
      annot.getObject().put('HPVPencil', true);
    },
  ]);
}

/**
 * The booklet's first page with a red drawing of a pen of Hossam Viewer for
 * Android: the lines of `inkedPdf`, 2 points wide, whose appearance shows
 * them 12 points thick, with a picture for each line of 연필 and the outlines
 * of the nib for 만년필.
 */
export function androidPenPdf(pen: 'pencil' | 'fountain'): Uint8Array<ArrayBuffer> {
  const [left, right, half, ys] = [100, 300, 6, [A4.height - 700, A4.height - 740]];
  const doc = new mupdf.PDFDocument(inkedPdf());
  try {
    const obj = inkOf(doc);
    const image = { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, BitsPerComponent: 8 };
    const pictures = ys.map(() => {
      const mask = doc.addStream(new Uint8Array([255]), { ...image, ColorSpace: 'DeviceGray' });
      return doc.addStream(new Uint8Array([255, 0, 0]), { ...image, ColorSpace: 'DeviceRGB', SMask: mask, HPVAt: [0, 0] });
    });
    const print = (x: number, y: number) =>
      Array.from({ length: 16 }, (_, i) => `${(x + half * Math.cos((i * Math.PI) / 8)).toFixed(2)} ${(y + half * Math.sin((i * Math.PI) / 8)).toFixed(2)} ${i ? 'l' : 'm'}\n`).join('');
    const ribbon = (y: number) => `${left} ${y - half} m\n${right} ${y - half} l\n${right} ${y + half} l\n${left} ${y + half} l\n`;
    const content =
      pen === 'pencil'
        ? ys.map((y, i) => `q ${right - left} 0.001 0 ${2 * half} ${left} ${y - half} cm /P${i} Do Q\n`).join('')
        : `/A gs 1 0 0 rg\n${ys.map((y) => print(left, y) + ribbon(y) + print(right, y)).join('')}f`;
    const box = [left - 7, ys[1] - 7, right + 7, ys[0] + 7];
    const ap = doc.addStream(`%HPVPen\n${content}`, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: box,
      Resources: pen === 'pencil' ? { XObject: { P0: pictures[0], P1: pictures[1] } } : { ExtGState: { A: { ca: 1 } } },
    });
    obj.put('AP', { N: ap });
    obj.put('Rect', box);
    obj.delete('RD');
    obj.put('BS', { W: 2 });
    obj.put('HPVPen', { Kind: pen, Strokes: pictures.map((picture) => (pen === 'pencil' ? { P: [picture] } : {})) });
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

/** The drawing on the first page of `doc`, the last of its annotations. */
function inkOf(doc: mupdf.PDFDocument): mupdf.PDFObject {
  const annots = doc.findPage(0).get('Annots');
  return annots.get(annots.length - 1);
}

/** How many lines the pen of Hossam Viewer for Android has kept for the drawing on the first page of `bytes`. */
export function penStrokes(bytes: Uint8Array): number {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return inkOf(doc).get('HPVPen', 'Strokes').length;
  } finally {
    doc.destroy();
  }
}

/** Whether each annotation of the first page of `bytes` is drawn with the grain of 연필. */
export function grained(bytes: Uint8Array): boolean[] {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return doc
      .loadPage(0)
      .getAnnotations()
      .map((annot) => annot.getObject().get('AP', 'N').readStream().asString().includes('/Grain SCN'));
  } finally {
    doc.destroy();
  }
}

/** The kinds of the annotations of the first page of `bytes` whose appearance has no resource dictionary. */
export function withoutResources(bytes: Uint8Array): string[] {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return doc
      .loadPage(0)
      .getAnnotations()
      .filter((annot) => !annot.getObject().get('AP', 'N').get('Resources').isDictionary())
      .map((annot) => annot.getType());
  } finally {
    doc.destroy();
  }
}

/** The booklet's first page with annotations another program made, each a new one of its kind set up by its function. */
function bookletWith(...annots: [mupdf.PDFAnnotationType, (annot: mupdf.PDFAnnotation) => void][]): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument(bookletPdf(1));
  try {
    const page = doc.loadPage(0);
    for (const [kind, edit] of annots) {
      const annot = page.createAnnotation(kind);
      edit(annot);
      annot.update();
    }
    page.destroy();
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * A one-page application form, as in mockup S26: text fields for a name
 * (filled in) and a phone number of at most 13 characters, a read-only text
 * field, a list to pick a plot from, a check box, two radio buttons of one
 * field, and a signature field. Field boxes are in PDF space, from the bottom left.
 */
export function formPdf(): Uint8Array<ArrayBuffer> {
  const { BTN_FIELD_IS_RADIO, BTN_FIELD_IS_NO_TOGGLE_TO_OFF, CH_FIELD_IS_COMBO, FIELD_IS_READ_ONLY } = mupdf.PDFWidget;
  return makePdf([A4], (_, { height }) => `BT /F2 18 Tf 72 ${height - 72} Td ${pdfString('Garden plot application')} Tj ET`, '', (doc) => {
    const page = doc.findPage(0);
    const widget = (rect: number[], entries: Record<string, unknown>) => doc.addObject({ Type: 'Annot', Subtype: 'Widget', F: 4, P: page, Rect: rect, ...entries });
    const form = (box: string) => doc.addStream(box, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 12, 12] });
    // each radio button needs a name of its own for its on state
    const size = doc.addObject({ FT: 'Btn', Ff: BTN_FIELD_IS_RADIO | BTN_FIELD_IS_NO_TOGGLE_TO_OFF, T: '(size)', V: 'Off' });
    const radios = ['Small', 'Large'].map((on, i) =>
      widget([72 + i * 60, 560, 84 + i * 60, 572], { Parent: size, AS: 'Off', AP: { N: { [on]: form('0 g 3 3 6 6 re f'), Off: form('') } } }),
    );
    size.put('Kids', radios);
    const fields = [
      widget([72, 700, 300, 722], { FT: 'Tx', T: '(name)', TU: '(Applicant name)', V: '(Kim)', DA: '(/Helv 12 Tf 0 g)' }),
      widget([72, 660, 300, 682], { FT: 'Tx', T: '(phone)', MaxLen: 13, DA: '(/Helv 0 Tf 0 g)' }),
      widget([72, 620, 300, 642], { FT: 'Tx', T: '(office)', Ff: FIELD_IS_READ_ONLY, V: '(Garden office)', DA: '(/Helv 12 Tf 0 g)' }),
      widget([72, 590, 200, 608], { FT: 'Ch', Ff: CH_FIELD_IS_COMBO, T: '(plot)', Opt: ['(A-1)', '(B-12)', '(C-3)'], V: '(A-1)', DA: '(/Helv 11 Tf 0 g)' }),
      widget([72, 530, 84, 542], { FT: 'Btn', T: '(agree)', V: 'Off', AS: 'Off' }),
      widget([72, 470, 300, 510], { FT: 'Sig', T: '(signature)' }),
    ];
    page.put('Annots', [...fields, ...radios]);
    const helv = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
    doc.getTrailer().get('Root').put('AcroForm', { Fields: [...fields, size], DA: '(/Helv 0 Tf 0 g)', DR: { Font: { Helv: helv } } });
  });
}

/**
 * Two pages with lists whose options keep another value than they show:
 * "city" to pick one from, on both pages; "crop", which keeps what its option
 * shows, as earlier versions wrote; "days" to pick several from; and "bed",
 * a list of one pick. Boxes are in PDF space, from the bottom left.
 */
export function choicesPdf(): Uint8Array<ArrayBuffer> {
  const { CH_FIELD_IS_COMBO, CH_FIELD_IS_MULTI_SELECT } = mupdf.PDFWidget;
  const small = { width: 300, height: 300 };
  return makePdf([small, small], () => '', '', (doc) => {
    const pages = [doc.findPage(0), doc.findPage(1)];
    const options = (...pairs: string[][]) => pairs.map((pair) => pair.map((text) => `(${text})`));
    const choice = (entries: Record<string, unknown>) => ({ FT: 'Ch', DA: '(/Helv 11 Tf 0 g)', ...entries });
    const widget = (page: number, rect: number[], entries: Record<string, unknown>) => doc.addObject({ Type: 'Annot', Subtype: 'Widget', F: 4, P: pages[page], Rect: rect, ...entries });
    const city = doc.addObject(choice({ T: '(city)', Ff: CH_FIELD_IS_COMBO, V: '(s)', Opt: options(['s', 'Seoul'], ['b', 'Busan'], ['d', 'Daegu']) }));
    const cities = pages.map((_, i) => widget(i, [10, 240, 100, 260], { Parent: city }));
    city.put('Kids', cities);
    const others = [
      widget(0, [10, 200, 100, 220], choice({ T: '(crop)', Ff: CH_FIELD_IS_COMBO, V: '(Lettuce)', Opt: options(['t', 'Tomato'], ['l', 'Lettuce']) })),
      widget(0, [110, 200, 200, 262], choice({ T: '(days)', Ff: CH_FIELD_IS_MULTI_SELECT, V: ['(mon)', '(wed)'], I: [0, 2], Opt: options(['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday']) })),
      widget(0, [210, 200, 290, 262], choice({ T: '(bed)', V: '(1)', Opt: options(['1', 'North'], ['2', 'South'], ['3', 'East']) })),
    ];
    pages[0].put('Annots', [cities[0], ...others]);
    pages[1].put('Annots', [cities[1]]);
    const helv = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
    doc.getTrailer().get('Root').put('AcroForm', { Fields: [city, ...others], DA: '(/Helv 0 Tf 0 g)', DR: { Font: { Helv: helv } } });
  });
}

/** Three pages with one text field, "name", on the first and the last of them, filled in with Kim and drawn on both. */
export function repeatedPdf(): Uint8Array<ArrayBuffer> {
  const small = { width: 300, height: 300 };
  return makePdf([small, small, small], () => '', '', (doc) => {
    const field = doc.addObject({ FT: 'Tx', T: '(name)', V: '(Kim)', DA: '(/Helv 11 Tf 0 g)' });
    const shown = [0, 2].map((i) => doc.addObject({ Type: 'Annot', Subtype: 'Widget', F: 4, P: doc.findPage(i), Rect: [10, 240, 100, 260], Parent: field }));
    field.put('Kids', shown);
    const helv = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
    doc.getTrailer().get('Root').put('AcroForm', { Fields: [field], DA: '(/Helv 0 Tf 0 g)', DR: { Font: { Helv: helv } } });
    [0, 2].forEach((i, k) => {
      doc.findPage(i).put('Annots', [shown[k]]);
      doc.loadPage(i).update();
    });
  });
}

/**
 * Three pages of which the second is full of what only it has, every text of
 * it saying SECRET, and much leads there: form fields, with and without their
 * page, one shown on the first page too, a structure tree, the page the file
 * opens at and an article. All pages show the same picture and font, and what
 * belongs to the others says KEEP.
 */
export function entangledPdf(): Uint8Array<ArrayBuffer> {
  const small = { width: 300, height: 300 };
  const says = (i: number) => (i === 1 ? 'SECRET' : 'KEEP');
  const shown = (i: number) => `BT /F1 14 Tf 20 260 Td ${pdfString(`${says(i)} page ${i + 1}`)} Tj ET q 60 0 0 60 20 150 cm /Shared Do Q${i === 1 ? ' q 60 0 0 60 120 150 cm /Own Do Q' : ''}`;
  return makePdf([small, small, small], shown, '', (doc) => {
    const pages = [0, 1, 2].map((i) => doc.findPage(i));
    const picture = (text: string) => doc.addStream(text.padEnd(16), { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, BitsPerComponent: 8, ColorSpace: 'DeviceGray' });
    const shared = picture('KEEP picture');
    pages.forEach((page, i) => page.get('Resources').put('XObject', i === 1 ? { Shared: shared, Own: picture('SECRET picture') } : { Shared: shared }));
    const widget = (entries: Record<string, unknown>) => doc.addObject({ Type: 'Annot', Subtype: 'Widget', F: 4, Rect: [20, 100, 120, 120], ...entries });
    const text = { FT: 'Tx', DA: '(/Helv 11 Tf 0 g)' };
    const named = widget({ ...text, P: pages[1], T: '(named)', V: '(SECRET one)' });
    const loose = widget({ ...text, T: '(loose)', V: '(SECRET two)' });
    const both = doc.addObject({ ...text, T: '(both)', V: '(KEEP both)' });
    const places = [0, 1].map((i) => widget({ P: pages[i], Parent: both }));
    both.put('Kids', places);
    const group = doc.addObject({ T: '(group)' });
    const inner = widget({ ...text, P: pages[1], Parent: group, T: '(inner)', V: '(SECRET three)' });
    group.put('Kids', [inner]);
    const note = doc.addObject({ Type: 'Annot', Subtype: 'Text', P: pages[1], Rect: [200, 200, 216, 216], Contents: '(SECRET note)' });
    pages[0].put('Annots', [places[0]]);
    pages[1].put('Annots', [named, loose, places[1], inner, note]);
    const root = doc.getTrailer().get('Root');
    const helv = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
    root.put('AcroForm', { Fields: [named, loose, both, group], CO: [named, both], DA: '(/Helv 0 Tf 0 g)', DR: { Font: { Helv: helv } } });
    root.put('OpenAction', [pages[1], 'Fit']);
    const bead = doc.addObject({ P: pages[1], R: [0, 0, 300, 300] });
    for (const way of ['N', 'V']) bead.put(way, bead);
    root.put('Threads', [doc.addObject({ F: bead })]);
    const tree = doc.addObject({ Type: 'StructTreeRoot' });
    const whole = doc.addObject({ S: 'Document', P: tree, Alt: '(SECRET whole)' });
    const element = (entries: Record<string, unknown>) => doc.addObject({ P: whole, ...entries });
    const [first, second] = [0, 1].map((i) => element({ S: 'P', Pg: pages[i], K: 0, ActualText: `(${says(i)} paragraph)` }));
    const across = element({ S: 'Sect', K: [0, 1].map((i) => ({ Type: 'MCR', Pg: pages[i], MCID: 1 })), ActualText: '(SECRET across)' });
    const noted = element({ S: 'Annot', K: { Type: 'OBJR', Obj: note }, Alt: '(SECRET of a note)' });
    whole.put('K', [first, second, across, noted]);
    tree.put('K', whole);
    tree.put('ParentTree', { Nums: [0, [first, across], 1, [second, across], 2, noted] });
    root.put('StructTreeRoot', tree);
  });
}

/** All `bytes` hold, every object and stream of them, as text. */
export function everything(bytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    const held: string[] = [];
    for (let n = 1; n < doc.countObjects(); n++) {
      const obj = doc.newIndirect(n);
      held.push(obj.resolve().toString());
      if (obj.isStream()) held.push(obj.readStream().asString());
    }
    return held.join('\n');
  } finally {
    doc.destroy();
  }
}

/** The booklet with a field that holds an electronic signature, or an empty one. */
export function signedPdf(signed = true): Uint8Array<ArrayBuffer> {
  const doc = new mupdf.PDFDocument(bookletPdf(3));
  try {
    const value = doc.addObject({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 10, 20, 10], Contents: '(signature)' });
    const page = doc.findPage(2);
    const field = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: '(sign)', F: 4, Rect: [100, 100, 200, 140], P: page, ...(signed && { V: value }) });
    page.put('Annots', [field]);
    doc.getTrailer().get('Root').put('AcroForm', { Fields: [field], SigFlags: signed ? 3 : 0 });
    return saved(doc);
  } finally {
    doc.destroy();
  }
}

/** The value each field of `bytes` keeps, by its name. */
export function keptValues(bytes: Uint8Array): Record<string, string> {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
    return Object.fromEntries(Array.from({ length: fields.length }, (_, i) => [fields.get(i, 'T').asString(), String(fields.get(i, 'V'))]));
  } finally {
    doc.destroy();
  }
}

/** The text drawn for the field named `name` wherever `bytes` shows it. */
export function drawnFields(bytes: Uint8Array, name: string): (string | undefined)[] {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i).getWidgets())
      .flat()
      .filter((widget) => widget.getName() === name)
      .map((widget) => /\((.*)\) Tj/.exec(widget.getObject().get('AP', 'N').readStream().asString())?.[1]);
  } finally {
    doc.destroy();
  }
}

/**
 * `bytes`, a PDF of these fixtures saved without object streams, damaged: the
 * table of where its objects are is a few bytes off for object `n`, as in a
 * file another program changed by hand. mupdf finds out only when it reads
 * that object, and repairs the document then.
 */
export function misplaced(bytes: Uint8Array, n: number): Uint8Array<ArrayBuffer> {
  const file = Buffer.from(bytes);
  const table = /\nxref\s+0 \d+\s+/.exec(file.toString('latin1'))!;
  const entry = table.index + table[0].length + 20 * n;
  file.write(String(Number(file.toString('latin1', entry, entry + 10)) + 7).padStart(10, '0'), entry, 'latin1');
  return new Uint8Array(file);
}

/** The links bookletPdf puts on its first page. */
export const LINKS = (count: number): [mupdf.Rect, string][] => [
  [[72, 770, 168, 786], `#page=${count}`],
  [[400, 770, 490, 786], 'https://www.example.org/'],
  [[250, 770, 300, 786], 'javascript:alert(1)'],
];

/** Bytes that are not a PDF. */
export const notPdf = (): Uint8Array<ArrayBuffer> => new TextEncoder().encode('This is a text file, not a PDF.\n');

/** A PNG `width` by `height` pixels, red in its top half and blue in its bottom half, to put in as a picture. */
export function redOverBluePng(width = 40, height = 20): ArrayBuffer {
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  try {
    const pixels = pixmap.getPixels();
    const stride = pixmap.getStride();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) pixels.set(y < height / 2 ? [255, 0, 0] : [0, 0, 255], y * stride + x * 3);
    }
    return pixmap.asPNG().slice().buffer;
  } finally {
    pixmap.destroy();
  }
}
