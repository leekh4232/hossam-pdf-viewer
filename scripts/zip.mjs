// Packs dist/ into release/hossam-pdf-viewer-<manifest version>.zip for the
// Chrome Web Store, with manifest.json at the top of the zip. Run
// `npm run build` first. Dot files (.DS_Store), source maps and test files are
// left out. The zip is written with node:zlib alone, so it needs no zip
// program and no package, on macOS and Windows alike.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, sep } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const SRC = 'dist';
const { version } = JSON.parse(await readFile(`${SRC}/manifest.json`, 'utf8'));
const out = `release/hossam-pdf-viewer-${version}.zip`;

const leftOut = (path) => path.split('/').some((part) => part.startsWith('.')) || path.endsWith('.map') || /\.test\.[cm]?[jt]s$/.test(path);

// zip paths use forward slashes; manifest.json goes first, the rest by name
const paths = (await readdir(SRC, { recursive: true })).map((path) => path.replaceAll(sep, '/'));
paths.sort((a, b) => (b === 'manifest.json') - (a === 'manifest.json') || a.localeCompare(b));

const files = [];
const skipped = [];
for (const path of paths) {
  const info = await stat(`${SRC}/${path}`);
  if (!info.isFile()) continue;
  if (leftOut(path)) {
    skipped.push(path);
    continue;
  }
  const data = await readFile(`${SRC}/${path}`);
  const deflated = deflateRawSync(data, { level: 9 });
  // already-compressed files such as PNGs can grow when deflated: store those as they are
  const stored = deflated.length >= data.length;
  files.push({ path, name: Buffer.from(path), time: info.mtime, crc: crc32(data), size: data.length, method: stored ? 0 : 8, body: stored ? data : deflated });
}

/** The 26 bytes a local file header and a central directory entry share. */
function shared({ name, method, time, crc, size, body }) {
  const b = Buffer.alloc(26);
  b.writeUInt16LE(20, 0); // version needed to extract: 2.0
  b.writeUInt16LE(0x0800, 2); // file names are UTF-8
  b.writeUInt16LE(method, 4); // 8 deflate, 0 stored
  b.writeUInt16LE((time.getHours() << 11) | (time.getMinutes() << 5) | (time.getSeconds() >> 1), 6);
  b.writeUInt16LE(((time.getFullYear() - 1980) << 9) | ((time.getMonth() + 1) << 5) | time.getDate(), 8);
  b.writeUInt32LE(crc, 10);
  b.writeUInt32LE(body.length, 14);
  b.writeUInt32LE(size, 18);
  b.writeUInt16LE(name.length, 22);
  return b; // the last two bytes, the extra field length, stay 0
}

const locals = [];
const centrals = [];
let offset = 0;
for (const file of files) {
  const header = shared(file);
  const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), header, file.name, file.body]);
  const tail = Buffer.alloc(14); // comment length, disk, attributes: 0; then the local header's offset
  tail.writeUInt32LE(offset, 10);
  centrals.push(Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), header, tail, file.name]));
  locals.push(local);
  offset += local.length;
}

const directory = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...locals, directory, end]);

await mkdir(dirname(out), { recursive: true });
await writeFile(out, zip);

const n = (bytes) => bytes.toLocaleString('en-US');
const row = (size, packed, label) => console.log(`${size.padStart(12)}  ${packed.padStart(12)}  ${label}`);
row('bytes', 'in zip', 'file');
for (const { path, size, body } of files) row(n(size), n(body.length), path);
const total = files.reduce((sum, { size }) => sum + size, 0);
row(n(total), n(zip.length), `${files.length} files -> ${out}`);
if (skipped.length) console.log(`left out: ${skipped.join(', ')}`);
