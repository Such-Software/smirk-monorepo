import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const [wallet, helper] = process.argv.slice(2);
const image = readFileSync(wallet);
const connector = readFileSync(helper);
if (connector.length < 1024 || connector.toString('ascii', 0, 2) !== 'MZ') throw Error('Expected the staged Windows connector executable');
const member = image.indexOf(connector);
if (member < 0 || image.indexOf(connector, member + 1) >= 0) throw Error('Portable wallet must contain the exact staged connector once');
const status = spawnSync(helper, [], { encoding: 'utf8', timeout: 15000 });
if (status.status !== 2 || status.stderr.trim() !== 'usage: smirk-connector tor --state DIR --cache DIR') {
  throw Error('The embedded Windows connector could not execute its offline usage command');
}
console.log('Verified the exact Windows connector in the portable wallet.');
