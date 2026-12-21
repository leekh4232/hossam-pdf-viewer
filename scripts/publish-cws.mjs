// Uploads the zip `npm run zip` made to the Chrome Web Store and submits it
// for review. Run by the release workflow, with the secrets cws-api.mjs reads.
import { readFile } from 'node:fs/promises';
import { api, call, item } from './cws-api.mjs';

const zipPath = process.argv[2];
if (!zipPath) throw new Error('usage: node scripts/publish-cws.mjs release/hossam-pdf-viewer-<version>.zip');

let upload = await call('POST', `${api}/upload/v2/${item}:upload`, await readFile(zipPath));
let state = upload.uploadState;
for (let i = 0; i < 30 && /IN_PROGRESS/.test(state ?? ''); i++) {
  await new Promise((r) => setTimeout(r, 10_000));
  state = (await call('GET', `${api}/v2/${item}:fetchStatus`)).lastAsyncUploadState;
}
if (state !== 'SUCCEEDED') throw new Error(`upload ended in state ${state}`);

await call('POST', `${api}/v2/${item}:publish`);
console.log('Submitted for review. It goes live with the visibility set in the Developer Dashboard once approved.');
