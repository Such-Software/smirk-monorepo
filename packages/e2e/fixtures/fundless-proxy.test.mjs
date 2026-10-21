import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, request } from 'node:http';
import { availablePort } from './fundless-sandbox.mjs';
import { startFundlessProxy } from './fundless-proxy.mjs';

test('launch-time proxy forwards only named local origins and refuses external and broadcast requests', async () => {
  let reached = 0;
  const backend = createServer((_request, response) => { reached++; response.end('local'); });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  const backendUrl = `http://127.0.0.1:${backend.address().port}/api/v1`;
  const port = await availablePort();
  const proxy = await startFundlessProxy({ port, backendUrl, originUrl: `http://127.0.0.1:${await availablePort()}` });
  const send = path => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end();
  });
  try {
    assert.equal(await send(`${backendUrl}/capabilities`), 200);
    assert.equal(await send('http://192.0.2.1:9/private/value'), 403);
    assert.equal(await send(`${backendUrl}/wow/broadcast`), 403);
    assert.equal(await send(`http://credential@127.0.0.1:${backend.address().port}/api/v1/auth`), 403);
    assert.equal(reached, 1);
    assert.equal(proxy.counts.matchedFinancialPaths, 1);
    assert.deepEqual(Object.keys(proxy.counts).sort(), ['denied', 'forwarded', 'matchedFinancialPaths']);
  } finally { await proxy.close(); await new Promise(resolve => backend.close(resolve)); }
});
