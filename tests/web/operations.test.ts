import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '../../src/payments/client.ts';
import { fake } from '../helpers/fake-sdp.ts';
import { a, LINK, owner, payoutRows as rows, wallet } from '../helpers/fixtures.ts';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { createOperations, OperationError } from '../../examples/alfrd-kit/operations.ts';

async function setup(projectId: string | undefined = 'proj_1') {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-ops-'));
  const sdp = fake();
  let n = 0;
  let clock = Date.now();
  const ops = createOperations({
    sdp: () => ({ client: sdp.client, wallet }),
    projectId,
    store: createIntentStore(dir),
    now: () => clock,
    newToken: () => `tok-${++n}`,
    approvalMs: 300_000,
  });
  return {
    dir,
    sdp,
    ops,
    tick: (ms: number) => (clock += ms),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

test('payout previews offline totals, executes once, and a repeat does not resend', async () => {
  const t = await setup();
  try {
    const p: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    assert.equal(p.preview.total, '1.000000');
    assert.equal(p.preview.ok, true);
    assert.equal(t.sdp.posts.length, 0, 'preview must not write to SDP');
    const first: any = await t.ops.execute({ token: p.token });
    assert.equal(first.status, 'accepted');
    assert.equal(first.providerId, 'batch_1');
    await assert.rejects(t.ops.execute({ token: p.token }), /expired or was already used/);
    const again: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    assert.equal(again.preview.repeat, 'accepted');
    const second: any = await t.ops.execute({ token: again.token });
    assert.equal(second.repeated, true);
    assert.equal(t.sdp.executes().filter((x) => x.path.includes('batches')).length, 1);
  } finally {
    await t.cleanup();
  }
});

test('payout rejects bad input, a changed run, and an expired approval', async () => {
  const t = await setup();
  try {
    await assert.rejects(t.ops.preview('payout', { reference: 'r', recipients: [] }), /1-10/);
    await assert.rejects(
      t.ops.preview('payout', { reference: 'r', recipients: [{ ...rows[0], destination: owner }] }),
      /source wallet/,
    );
    await assert.rejects(
      t.ops.preview('payout', { reference: 'r', recipients: [rows[0], rows[0]] }),
      /duplicates/,
    );
    await assert.rejects(
      t.ops.preview('payout', { reference: 'r', recipients: [{ ...rows[0], amount: 0.5 }] }),
      OperationError,
    );
    const p: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    await t.ops.execute({ token: p.token });
    await assert.rejects(
      t.ops.preview('payout', { reference: 'run1', recipients: [{ ...rows[0], amount: '0.60' }] }),
      /different terms/,
    );
    const q: any = await t.ops.preview('payout', { reference: 'run2', recipients: rows });
    t.tick(301_000);
    await assert.rejects(t.ops.execute({ token: q.token }), /expired/);
  } finally {
    await t.cleanup();
  }
});

test('payout needs a project id before any recipient is registered', async () => {
  const t = await setup('');
  try {
    const p: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    await assert.rejects(t.ops.execute({ token: p.token }), /SDP_PROJECT_ID/);
    assert.equal(t.sdp.posts.length, 0);
  } finally {
    await t.cleanup();
  }
});

test('two simultaneous approvals of one payout send one batch', async () => {
  const t = await setup();
  try {
    const p1: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    const p2: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    const results: any[] = await Promise.all([
      t.ops.execute({ token: p1.token }),
      t.ops.execute({ token: p2.token }),
    ]);
    assert.equal(results.filter((r) => r.repeated).length, 1);
    assert.equal(t.sdp.executes().filter((x) => x.path.includes('batches')).length, 1);
  } finally {
    await t.cleanup();
  }
});

test('an unknown payout outcome is recorded and resumed with the same idempotency key', async () => {
  const t = await setup();
  try {
    t.sdp.state.failBatch = new ApiError('timeout', null, true);
    const p: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    await assert.rejects(t.ops.execute({ token: p.token }), /timeout/);
    const intents = await t.ops.intents();
    assert.equal(intents[0]?.status, 'unknown');
    t.sdp.state.failBatch = null;
    const q: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    assert.equal(q.preview.repeat, 'unknown');
    const done: any = await t.ops.execute({ token: q.token });
    assert.equal(done.status, 'accepted');
    const keys = t.sdp
      .executes()
      .filter((x) => x.path.includes('batches'))
      .map((x) => x.key);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
  } finally {
    await t.cleanup();
  }
});

test('payout status reports each recipient so a partial failure is visible', async () => {
  const t = await setup();
  try {
    const p: any = await t.ops.preview('payout', { reference: 'run1', recipients: rows });
    await t.ops.execute({ token: p.token });
    t.sdp.state.failedRecipient = 1;
    const status: any = await t.ops.status('payout', 'run1');
    const outcomes = status.detail.recipients.map((r: any) => r.status);
    assert.deepEqual(outcomes, ['processing', 'failed', 'processing']);
    assert.equal(status.detail.recipients[1].error, 'Transfer rejected');
  } finally {
    await t.cleanup();
  }
});

test('invoice link is returned once and never written to disk', async () => {
  const t = await setup();
  try {
    const p: any = await t.ops.preview('invoice', {
      reference: 'inv-a',
      amount: '0.75',
      minutes: 60,
    });
    const made: any = await t.ops.execute({ token: p.token });
    assert.match(made.paymentUrl, /secret-link-token/);
    const status: any = await t.ops.status('invoice', 'inv-a');
    assert.equal(JSON.stringify(status).includes(LINK), false);
    for (const name of await readdir(t.dir))
      assert.equal((await readFile(join(t.dir, name), 'utf8')).includes(LINK), false);
    await assert.rejects(
      t.ops.preview('invoice', { reference: 'x', amount: '1', minutes: 5 }),
      /15 to 1440/,
    );
  } finally {
    await t.cleanup();
  }
});

test('subscription is bound to the reviewed updatedAt and cancel reports approval state', async () => {
  const t = await setup();
  try {
    const p: any = await t.ops.preview('subscription', {
      reference: 'sub-a',
      destination: a,
      amount: '0.10',
      periodHours: 24,
    });
    await t.ops.execute({ token: p.token });
    const act: any = await t.ops.preview('action', { reference: 'sub-a', action: 'activate' });
    assert.equal(act.preview.updatedAt, '2026-12-03T10:00:00.000Z');
    const collect: any = await t.ops.preview('action', { reference: 'sub-a', action: 'collect' });
    assert.equal(collect.token, undefined);
    assert.match(collect.preview.notes[0], /Nothing is due/);
    const activated: any = await t.ops.execute({ token: act.token });
    assert.equal(activated.detail.scheduleStatus, 'active');
    const cancel: any = await t.ops.preview('action', { reference: 'sub-a', action: 'cancel' });
    const cancelled: any = await t.ops.execute({ token: cancel.token });
    assert.equal(cancelled.detail.tokenApproval, 'revoked');
  } finally {
    await t.cleanup();
  }
});
