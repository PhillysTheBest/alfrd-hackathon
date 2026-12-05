import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { ApiError, operationKey } from '../../src/payments/client.ts';
import { USDC_MINT } from '../../src/payments/values.ts';
import { hashInput } from '../../examples/alfrd-kit/intents.ts';
import { a, b, owner, SECRET, sig } from '../helpers/fixtures.ts';
import { startApp } from '../helpers/server.ts';

const send = { reference: 'demo-001', destination: a, amount: '0.10' };

test('without SDP configuration the pages load and every payment API is unavailable', async () => {
  const web = await startApp({ client: undefined, wallet: undefined });
  try {
    for (const page of ['/', '/guide/', '/examples/approval-workspace/'])
      assert.equal((await web.call('GET', page)).status, 200);
    assert.equal((await web.call('GET', '/api/state')).status, 503);
    assert.equal((await web.call('GET', '/api/transfers/demo-001')).status, 503);
    assert.equal((await web.post('/api/transfers/preview', send)).status, 503);
    assert.equal((await web.post('/api/ops/execute', { token: 'made-up' })).status, 503);
    assert.equal(
      (await web.call('GET', '/api/state', { headers: { Host: 'evil.example' } })).status,
      403,
    );
  } finally {
    await web.close();
  }
});

test('b hosts, origins and content types are refused', async () => {
  const web = await startApp();
  try {
    const rebound = await web.call('GET', '/api/state', { headers: { Host: 'evil.example' } });
    assert.equal(rebound.status, 403);
    const endpoint = '/api/transfers/preview';
    const noOrigin = await web.call('POST', endpoint, {
      body: send,
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal((await web.post(endpoint, send, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await web.post(endpoint, send, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await web.post(endpoint, send, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await web.call('DELETE', '/api/state')).status, 405);
    const huge = await web.call('POST', endpoint, {
      body: JSON.stringify({ filler: 'x'.repeat(10_000) }),
      headers: { Origin: `http://127.0.0.1:${web.port}`, 'Content-Type': 'application/json' },
    });
    assert.equal(huge.status, 413);
    assert.equal(web.sdp.calls.length, 0);
  } finally {
    await web.close();
  }
});

test('state shows the wallet and never the key', async () => {
  const web = await startApp();
  try {
    const reply = await web.call('GET', '/api/state');
    assert.deepEqual(reply.json().wallet, { address: owner, usdc: '5.000000' });
    assert.equal(reply.json().network, 'devnet');
    assert.ok(!reply.text.includes(SECRET));
  } finally {
    await web.close();
  }
});

test('a preview sends nothing and issues one approval', async () => {
  const web = await startApp();
  try {
    const reply = await web.post('/api/transfers/preview', send);
    assert.equal(reply.status, 200);
    assert.equal(reply.json().token, 'token-1');
    assert.deepEqual(reply.json().preview, {
      kind: 'transfer',
      reference: 'demo-001',
      destination: a,
      amount: '0.100000',
      from: owner,
      available: '5.000000',
      ok: true,
      notes: [],
      repeat: null,
    });
    assert.equal(web.sdp.sends().length, 0);
    assert.deepEqual(await readdir(web.dir), []);
    const bad = await web.post('/api/transfers/preview', { ...send, destination: 'nope' });
    assert.equal(bad.status, 400);
    assert.match(bad.json().error, /^Recipient:/);
    assert.match(
      (await web.post('/api/transfers/preview', { ...send, amount: '1e3' })).json().error,
      /^Amount:/,
    );
    assert.match(
      (await web.post('/api/transfers/preview', { ...send, reference: '../x' })).json().error,
      /^Reference:/,
    );
  } finally {
    await web.close();
  }
});

test('approval sends the previewed payment once and records it first', async () => {
  const web = await startApp();
  try {
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    const reply = await web.post('/api/ops/execute', {
      token,
      destination: b,
      amount: '99',
      reference: 'swapped',
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.json().reference, 'demo-001');
    assert.equal(web.sdp.sends().length, 1);
    assert.deepEqual(web.sdp.sends()[0], {
      path: '/v1/payments/transfers/execute',
      body: {
        sourceCustodyWalletId: 'cwlt_1',
        destination: a,
        token: USDC_MINT,
        amount: '0.100000',
        memo: 'demo-001',
      },
      key: operationKey('transfer', 'cwlt_1', 'demo-001'),
    });
    const record = await web.intents.read('transfer', 'demo-001');
    assert.equal(record?.status, 'accepted');
    assert.equal(record?.result?.signature, sig);
    const again = await web.post('/api/ops/execute', { token });
    assert.equal(again.status, 400);
    assert.match(again.json().error, /expired or was already used/);
    assert.equal(web.sdp.sends().length, 1);
    assert.equal((await web.post('/api/ops/execute', { token: 'made-up' })).status, 400);
  } finally {
    await web.close();
  }
});

test('an approval expires', async () => {
  let clock = 1_000_000;
  const web = await startApp({ now: () => clock });
  try {
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    clock += 6 * 60_000;
    assert.equal((await web.post('/api/ops/execute', { token })).status, 400);
    assert.equal(web.sdp.sends().length, 0);
  } finally {
    await web.close();
  }
});

test('a reference cannot be reused for a different payment', async () => {
  const web = await startApp();
  try {
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    await web.post('/api/ops/execute', { token });
    const clash = await web.post('/api/transfers/preview', { ...send, amount: '0.20' });
    assert.equal(clash.status, 409);
    assert.match(clash.json().error, /different terms/);
    const repeat = await web.post('/api/transfers/preview', send);
    assert.equal(repeat.json().preview.repeat, 'accepted');
  } finally {
    await web.close();
  }
});

test('a retry after a crash repeats the original operation key', async () => {
  const web = await startApp();
  try {
    const at = '2026-12-01T10:00:00.000Z';
    const input = { reference: 'demo-001', destination: a, amount: '0.100000' };
    await web.intents.write({
      schema: 1,
      kind: 'transfer',
      reference: 'demo-001',
      inputHash: hashInput(input),
      input,
      status: 'submitted',
      providerId: null,
      result: null,
      failure: null,
      createdAt: at,
      updatedAt: at,
    });
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    assert.equal((await web.post('/api/ops/execute', { token })).status, 200);
    assert.equal(web.sdp.sends()[0]?.key, operationKey('transfer', 'cwlt_1', 'demo-001'));
    assert.equal((await web.intents.read('transfer', 'demo-001'))?.createdAt, at);
  } finally {
    await web.close();
  }
});

test('a failed send keeps the reference and says the outcome is unknown', async () => {
  const web = await startApp();
  try {
    web.sdp.failNextSend(
      new ApiError('403 INSUFFICIENT_PERMISSIONS', 403, true, {
        code: 'INSUFFICIENT_PERMISSIONS',
        action: 'transfers.execute',
      }),
    );
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    const reply = await web.post('/api/ops/execute', { token });
    assert.equal(reply.status, 502);
    assert.equal(reply.json().outcomeUnknown, true);
    assert.match(reply.json().advice, /"execute" for "transfers"/);
    const record = await web.intents.read('transfer', 'demo-001');
    assert.equal(record?.status, 'unknown');
    assert.match(record?.failure ?? '', /INSUFFICIENT_PERMISSIONS/);
    const state = (await web.call('GET', '/api/state')).json();
    assert.equal(state.operations[0].progress, 'unknown');
    assert.ok(!JSON.stringify(state).includes(SECRET));

    web.sdp.failNextSend(new Error('Transfer response differs from request'));
    const second = (await web.post('/api/transfers/preview', send)).json();
    const mismatch = await web.post('/api/ops/execute', { token: second.token });
    assert.equal(mismatch.status, 502);
    assert.equal(mismatch.json().outcomeUnknown, true);
  } finally {
    await web.close();
  }
});

test('the policy can refuse a payment before any approval exists', async () => {
  const web = await startApp({}, '50000');
  try {
    const reply = await web.post('/api/transfers/preview', send);
    assert.equal(reply.status, 200);
    assert.equal(reply.json().token, undefined);
    assert.equal(reply.json().preview.ok, false);
    assert.match(reply.json().preview.notes[0], /enough test USDC/);
    const self = await web.post('/api/transfers/preview', { ...send, destination: owner });
    assert.match(self.json().preview.notes.join(' '), /this wallet/);
  } finally {
    await web.close();
  }
});

test('checking a payment updates its record and reports chain evidence', async () => {
  const web = await startApp();
  try {
    const { token } = (await web.post('/api/transfers/preview', send)).json();
    await web.post('/api/ops/execute', { token });
    web.sdp.settle();
    const reply = await web.call('GET', '/api/transfers/demo-001');
    assert.equal(reply.status, 200);
    assert.equal(reply.json().progress, 'done');
    assert.match(reply.json().explorer, /explorer\.solana\.com\/tx\//);
    assert.equal(reply.json().evidence.status, 'not-finalized-or-unavailable');
    assert.equal(
      (await web.intents.read('transfer', 'demo-001'))?.result?.transferStatus,
      'finalized',
    );
    assert.equal((await web.call('GET', '/api/transfers/missing')).status, 404);
  } finally {
    await web.close();
  }
});

test('readiness is served without payments configured and b API routes stay closed', async () => {
  const h = await startApp({ client: undefined, wallet: undefined });
  try {
    const ready = await h.call('GET', '/api/readiness');
    assert.equal(ready.status, 200);
    assert.equal(ready.json().state, 'configuration_missing');
    assert.equal((await h.call('GET', '/api/state')).status, 503);
  } finally {
    await h.close();
  }
});

test('readiness never sends and keeps the key out of the response', async () => {
  const h = await startApp();
  try {
    const ready = await h.call('GET', '/api/readiness');
    assert.equal(ready.json().state, 'ready');
    assert.equal(h.sdp.sends().length, 0);
    assert.ok(!ready.text.includes(SECRET));
    assert.equal((await h.call('POST', '/api/readiness')).status, 403);
  } finally {
    await h.close();
  }
});

test('the evidence export lists intent records without secrets', async () => {
  const web = await startApp();
  try {
    await web.intents.write({
      schema: 1,
      kind: 'invoice',
      reference: 'inv-1',
      inputHash: 'abc',
      input: {},
      status: 'accepted',
      providerId: 'inv_1',
      result: { invoiceStatus: 'awaiting_payment' },
      failure: null,
      createdAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:00.000Z',
    });
    const out = await web.call('GET', '/api/evidence');
    assert.equal(out.status, 200);
    assert.equal(out.json().wallet, owner);
    assert.equal(out.json().operations[0].verification, 'provider-reported');
    assert.ok(!out.text.includes(SECRET));
    assert.doesNotMatch(out.text, /Bearer|publicToken/);
    const intents = await web.call('GET', '/api/intents');
    assert.equal(intents.json().intents[0].reference, 'inv-1');
  } finally {
    await web.close();
  }
});
