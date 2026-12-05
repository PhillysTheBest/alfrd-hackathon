import { test } from 'node:test';
import assert from 'node:assert/strict';
import { USDC_MINT } from '../../src/payments/values.ts';
import { inspectTransaction } from '../../src/solana/transactions.ts';
const recipient = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const tokenAccount = 'So11111111111111111111111111111111111111112';
const reference = 'SysvarRent111111111111111111111111111111111';
const other = 'Vote111111111111111111111111111111111111111';
const sig = '1'.repeat(64);
const expected = { destination: recipient, amount: '1.5', reference };

function transferInstruction(destination: string, amount: string, mint = USDC_MINT) {
  return {
    program: 'spl-token',
    parsed: {
      type: 'transferChecked',
      info: { destination, mint, tokenAmount: { amount, decimals: 6 } },
    },
  };
}
function chain(
  over: {
    err?: unknown;
    credit?: string;
    mint?: string;
    owner?: string;
    keys?: string[];
    instructions?: unknown[] | null;
    inner?: unknown[];
  } = {},
) {
  const keys = over.keys ?? [tokenAccount, reference];
  const balance = {
    accountIndex: 0,
    mint: over.mint ?? USDC_MINT,
    owner: over.owner ?? recipient,
    uiTokenAmount: { amount: over.credit ?? '1500000', decimals: 6 },
  };
  const instructions =
    over.instructions === undefined
      ? [transferInstruction(tokenAccount, '1500000')]
      : over.instructions;
  return async () =>
    new Response(
      JSON.stringify({
        id: 1,
        result: {
          transaction: {
            signatures: [sig],
            message: {
              accountKeys: keys.map((pubkey) => ({ pubkey })),
              ...(instructions === null ? {} : { instructions }),
            },
          },
          meta: {
            err: over.err ?? null,
            preTokenBalances: [],
            postTokenBalances: [balance],
            innerInstructions: over.inner ? [{ instructions: over.inner }] : [],
          },
        },
      }),
    );
}
async function codes(over: Parameters<typeof chain>[0]) {
  const r = await inspectTransaction(sig, expected, chain(over));
  assert.ok('rejections' in r);
  return { r, codes: r.rejections.map((x) => x.code) };
}

test('an exact finalized transfer has no rejections', async () => {
  const { r, codes: c } = await codes({});
  assert.deepEqual(c, []);
  assert.ok('matchesExpected' in r && r.matchesExpected && r.transferInstruction === true);
});
test('a transfer made through a CPI inner instruction is recognised', async () => {
  const { codes: c } = await codes({
    instructions: [],
    inner: [transferInstruction(tokenAccount, '1500000')],
  });
  assert.deepEqual(c, []);
});
test('an under-payment names the amount that arrived', async () => {
  const { r, codes: c } = await codes({
    credit: '1000000',
    instructions: [transferInstruction(tokenAccount, '1000000')],
  });
  assert.deepEqual(c, ['wrong_amount', 'not_token_transfer']);
  assert.ok('rejections' in r && /1\.000000, expected 1\.500000/.test(r.rejections[0]!.reason));
});
test('an over-payment is rejected, not accepted as at-least', async () => {
  const { codes: c } = await codes({
    credit: '2000000',
    instructions: [transferInstruction(tokenAccount, '2000000')],
  });
  assert.deepEqual(c, ['wrong_amount', 'not_token_transfer']);
});
test('a credit to another owner is a wrong recipient', async () => {
  const { codes: c } = await codes({ owner: other });
  assert.deepEqual(c, ['wrong_recipient', 'not_token_transfer']);
});
test('a credit in another token is a wrong mint', async () => {
  const { codes: c } = await codes({ mint: other });
  assert.deepEqual(c, ['wrong_mint', 'not_token_transfer']);
});
test('a missing reference key is reported', async () => {
  const { codes: c } = await codes({ keys: [tokenAccount] });
  assert.deepEqual(c, ['wrong_reference']);
});
test('a balance change without a transfer instruction is not a payment', async () => {
  assert.deepEqual((await codes({ instructions: [] })).codes, ['not_token_transfer']);
  assert.deepEqual((await codes({ instructions: [transferInstruction(other, '1500000')] })).codes, [
    'not_token_transfer',
  ]);
  assert.deepEqual(
    (await codes({ instructions: [transferInstruction(tokenAccount, '1500000', other)] })).codes,
    ['not_token_transfer'],
  );
});
test('a missing instruction list is unchecked, not a pass or a failure', async () => {
  const { r, codes: c } = await codes({ instructions: null });
  assert.deepEqual(c, []);
  assert.ok('transferInstruction' in r && r.transferInstruction === null);
});
test('a failed transaction reports tx_failed and never matches', async () => {
  const { r, codes: c } = await codes({ err: { InstructionError: [0, 'Custom'] } });
  assert.deepEqual(c, ['tx_failed']);
  assert.ok('matchesExpected' in r && !r.matchesExpected);
});
