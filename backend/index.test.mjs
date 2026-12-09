import test from 'node:test';
import assert from 'node:assert/strict';
import { handler } from './index.mjs';

const call = (path, { method = 'POST', body, headers = {} } = {}) =>
  handler({ rawPath: path, requestContext: { http: { method } }, headers, body: body === undefined ? undefined : JSON.stringify(body) });

test('unknown endpoints and non-POST are 404', async () => {
  assert.equal((await call('/api/nope')).statusCode, 404);
  assert.equal((await call('/api/createInvite', { method: 'GET' })).statusCode, 404);
});

test('signed-in endpoints reject a missing or malformed token', async () => {
  for (const name of ['createInvite', 'acceptInvite', 'renameSelf', 'endPair', 'notify']) {
    const res = await call(`/api/${name}`, { body: {} });
    assert.equal(res.statusCode, 401, name);
    assert.equal(JSON.parse(res.body).error.code, 'unauthenticated');
  }
  assert.equal((await call('/api/notify', { body: {}, headers: { authorization: 'Bearer not-a-token' } })).statusCode, 401);
});

test('bad JSON is a 400, and previewInvite is public but validates its input', async () => {
  const bad = await handler({ rawPath: '/api/previewInvite', requestContext: { http: { method: 'POST' } }, headers: {}, body: '{nope' });
  assert.equal(bad.statusCode, 400);
  const missing = await call('/api/previewInvite', { body: {} });
  assert.equal(missing.statusCode, 400);
  assert.equal(JSON.parse(missing.body).error.code, 'invalid-argument');
});
