// Looks at or changes the store item by hand (cws-manage.yml): `status`
// prints fetchStatus whole, `cancel` withdraws the submission under review
// (cancelSubmission), `publish` submits the uploaded version again; both then
// print fetchStatus.
import { api, call, item } from './cws-api.mjs';

const action = process.argv[2] ?? 'status';
const ACTIONS = { cancel: 'cancelSubmission', publish: 'publish' };
if (action !== 'status' && !ACTIONS[action]) throw new Error(`unknown action ${action}: status, cancel or publish`);

if (ACTIONS[action]) await call('POST', `${api}/v2/${item}:${ACTIONS[action]}`);
await call('GET', `${api}/v2/${item}:fetchStatus`);
