// Builds the unpacked extension into dist/, or the folder given after the
// command: the static pages from static/, the TypeScript entry points bundled
// by esbuild, and mupdf and HarfBuzz copied as they are.
import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const out = process.argv[2] ?? 'dist';

await rm(out, { recursive: true, force: true });
await cp('static', out, { recursive: true });
// The extension's own license, which the settings page links to. License
// copies take a .txt name: Chrome serves an extension file without a known
// extension as application/octet-stream, which downloads instead of showing.
await cp('LICENSE', `${out}/LICENSE.txt`);

// mupdf.js loads mupdf-wasm.wasm from next to itself (import.meta.url), so
// its three files are copied side by side instead of being bundled. The .br
// copies in the package are for web servers and are left out.
for (const file of ['mupdf.js', 'mupdf-wasm.js', 'mupdf-wasm.wasm']) {
  await cp(`node_modules/mupdf/dist/${file}`, `${out}/vendor/mupdf/${file}`);
}
await cp('node_modules/mupdf/LICENSE', `${out}/vendor/mupdf/LICENSE.txt`);
// the worker calls HarfBuzz's WASM itself (src/worker/variable.ts), so its JavaScript is left out; its license is in static/
await cp('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm', `${out}/vendor/harfbuzz/harfbuzz-subset.wasm`);

// `import ... from "mupdf"` in the worker becomes an import of the copy above.
const mupdfCopy = {
  name: 'mupdf-copy',
  setup(b) {
    b.onResolve({ filter: /^mupdf$/ }, () => ({ path: './vendor/mupdf/mupdf.js', external: true }));
  },
};

await build({
  entryPoints: {
    background: 'src/background.ts',
    popup: 'src/popup.ts',
    options: 'src/options.ts',
    viewer: 'src/viewer/main.ts',
    'pdf-worker': 'src/worker/pdf-worker.ts',
  },
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome125',
  plugins: [mupdfCopy],
  logLevel: 'info',
});
