import assert from 'node:assert/strict';
import test from 'node:test';
import { liveCheck, MEMO_REFERENCE } from '../../app/pay/live-check.ts';
import { a, fake } from '../helpers/fake-sdp.ts';

const quiet = () => {};
const inspect = (async (sig: string) => ({
  status: 'not-finalized-or-unavailable' as const,
  explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
})) as unknown as NonNullable<Parameters<typeof liveCheck>[0]['inspect']>;

test('live check without --execute previews the memo transfer and sends nothing', async () => {
  const sdp = fake();
  const lines: string[] = [];
  const r = await liveCheck({
    client: sdp.client,
    walletId: 'cwlt_1',
    reserve: a,
    execute: false,
    log: (l) => lines.push(l),
    inspect,
  });
  assert.equal(r.ready, true);
  assert.equal(r.sent, false);
  assert.equal(sdp.posts.length, 0, 'preview must not post to SDP');
  assert.ok(lines.some((l) => l.includes(MEMO_REFERENCE) && l.includes('0.010000')));
});

test('live check stops before the preview when setup is not ready', async () => {
  for (const [walletId, reserve] of [
    [undefined, a],
    ['cwlt_unknown', a],
    ['cwlt_1', undefined],
  ] as const) {
    const sdp = fake();
    const r = await liveCheck({
      client: sdp.client,
      walletId,
      reserve,
      execute: true,
      log: quiet,
      inspect,
    });
    assert.equal(r.sent, false);
    assert.equal(sdp.posts.length, 0);
  }
});

test('an unfunded wallet is not ready and sends nothing even with --execute', async () => {
  const sdp = fake({ usdc: '0' });
  const r = await liveCheck({
    client: sdp.client,
    walletId: 'cwlt_1',
    reserve: a,
    execute: true,
    log: quiet,
    inspect,
  });
  assert.equal(r.ready, false);
  assert.equal(sdp.posts.length, 0);
});

test('--execute sends one 0.01 transfer with the reference as memo and prints the Explorer link', async () => {
  const sdp = fake();
  const lines: string[] = [];
  const r = await liveCheck({
    client: sdp.client,
    walletId: 'cwlt_1',
    reserve: a,
    execute: true,
    log: (l) => lines.push(l),
    inspect,
  });
  assert.equal(sdp.sends().length, 1);
  const body = sdp.sends()[0]!.body;
  assert.equal(body.memo, MEMO_REFERENCE);
  assert.equal(body.destination, a);
  assert.equal(body.amount, '0.010000');
  assert.equal(r.sent, true);
  assert.equal(r.signature, '1'.repeat(64));
  assert.equal(r.explorer, `https://explorer.solana.com/tx/${r.signature}?cluster=devnet`);
  assert.ok(lines.includes(`Explorer: ${r.explorer}`));
});
