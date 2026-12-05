import { type Client } from '../../src/payments/client.ts';
import { USDC_MINT } from '../../src/payments/values.ts';

export const owner = 'So11111111111111111111111111111111111111112';
export const a = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
export const LINK = 'secret-link-token';

// An in-memory SDP: enough of the wallet, recipient, payout, invoice and schedule routes to
// drive the offline tests and a local browser session without any network.
export function fake(options: { usdc?: string } = {}) {
  const posts: { path: string; key: string | undefined; body: any }[] = [];
  const calls: string[] = [];
  const accounts = new Map<string, { counterpartyId: string; address: string }>();
  let batchRows: any[] = [];
  let subscription: any = null;
  const state = {
    failBatch: null as Error | null,
    failSend: null as Error | null,
    failedRecipient: -1,
    batchStatus: 'processing',
    transferStatus: 'processing',
  };
  const transfer = (body: any) => ({
    id: 'xfr1',
    status: state.transferStatus,
    signature: '1'.repeat(64),
    error: null,
    source: owner,
    destination: body.destination,
    token: USDC_MINT,
    amount: body.amount,
  });
  let sent: any = { destination: a, amount: '0.1' };
  const sub = (status: string, updatedAt: string) => ({
    recurringPayment: {
      id: 'sub_1',
      sourceCustodyWalletId: 'cwlt_1',
      counterpartyId: subscription.counterpartyId,
      counterpartyAccountId: subscription.counterpartyAccountId,
      destinationAddress: subscription.destinationAddress,
      token: USDC_MINT,
      amount: subscription.amount,
      periodHours: subscription.periodHours,
      updatedAt,
      nextCollectionDueAt: null,
      authorizationSignature: null,
      planCreationSignature: null,
      status,
      pausedReason: null,
    },
  });
  const batch = () => ({
    batch: {
      id: 'batch_1',
      externalId: 'run1',
      sourceCustodyWalletId: 'cwlt_1',
      status: state.batchStatus,
    },
    recipients: batchRows.map((r, i) => ({
      ...r,
      status:
        i === state.failedRecipient
          ? 'failed'
          : state.batchStatus === 'confirmed'
            ? 'confirmed'
            : r.status,
      error: i === state.failedRecipient ? 'Transfer rejected' : null,
    })),
    transfers: [],
  });
  const client: Client = {
    async get(path) {
      calls.push(`GET ${path}`);
      if (path === '/v1/wallets')
        return {
          wallets: [
            {
              id: 'cwlt_1',
              walletId: 'privy_1',
              publicKey: owner,
              isRuntimeExecutionAllowed: true,
            },
          ],
        };
      if (path === '/v1/payments/wallets/privy_1/balances')
        return {
          walletBalances: {
            walletId: 'privy_1',
            address: owner,
            balances: [{ mint: USDC_MINT, decimals: 6, amount: options.usdc ?? '5000000' }],
          },
        };
      const acc = /^\/v1\/counterparties\/([\w-]+)\/accounts\/([\w-]+)$/.exec(path);
      if (acc) {
        const found = accounts.get(acc[2]!)!;
        return {
          account: {
            id: acc[2],
            counterpartyId: found.counterpartyId,
            status: 'active',
            accountKind: 'crypto_wallet',
            details: { network: 'solana', address: found.address },
          },
        };
      }
      if (path === '/v1/payments/transfers/xfr1') return { transfer: transfer(sent) };
      if (path === '/v1/payments/transfer-batches/batch_1') return batch();
      if (path === '/v1/payments/recurring-payments/sub_1')
        return sub(
          subscription.status ?? 'pending_activation',
          subscription.updatedAt ?? '2026-12-03T10:00:00.000Z',
        );
      if (path === '/v1/payments/requests/inv_1') return invoice();
      throw new Error(`unexpected GET ${path}`);
    },
    async post(path, body: any, key) {
      calls.push(`POST ${path}`);
      posts.push({ path, key, body });
      if (path === '/v1/payments/transfers/execute') {
        if (state.failSend) throw state.failSend;
        sent = body;
        return { transfer: transfer(body) };
      }
      if (path === '/v1/counterparties')
        return {
          counterparty: {
            id: `cp_${body.externalId}`,
            externalId: body.externalId,
            status: 'active',
          },
        };
      const acc = /^\/v1\/counterparties\/([\w-]+)\/accounts$/.exec(path);
      if (acc) {
        const accountId = `acc_${acc[1]}`;
        accounts.set(accountId, { counterpartyId: acc[1]!, address: body.details.address });
        return {
          account: {
            id: accountId,
            counterpartyId: acc[1],
            accountKind: 'crypto_wallet',
            details: body.details,
          },
        };
      }
      if (path.endsWith('/estimate'))
        return {
          estimate: {
            recipientCount: body.recipients.length,
            transactionCount: 1,
            estimatedFees: { sponsored: true },
            warnings: [],
          },
        };
      if (path === '/v1/payments/transfer-batches/execute') {
        await new Promise((r) => setTimeout(r, 5));
        if (state.failBatch) throw state.failBatch;
        batchRows = body.recipients.map((r: any, i: number) => ({
          id: `br_${i}`,
          externalId: r.externalId,
          counterpartyAccountId: r.counterpartyAccountId,
          destination: [...accounts.values()].find((x) => x.counterpartyId === r.counterpartyId)!
            .address,
          amount: r.amount,
          status: 'processing',
          transferId: null,
        }));
        return { ...batch(), batch: { ...batch().batch, externalId: body.externalId } };
      }
      if (path === '/v1/payments/requests') {
        return invoice(body);
      }
      if (path === '/v1/payments/recurring-payments') {
        subscription = {
          counterpartyId: body.counterpartyId,
          counterpartyAccountId: body.counterpartyAccountId,
          destinationAddress: [...accounts.values()].find(
            (x) => x.counterpartyId === body.counterpartyId,
          )!.address,
          amount: body.amount,
          periodHours: body.periodHours,
          status: 'pending_activation',
          updatedAt: '2026-12-03T10:00:00.000Z',
        };
        return sub('pending_activation', subscription.updatedAt);
      }
      if (path.endsWith('/activate')) {
        subscription.status = 'active';
        subscription.updatedAt = '2026-12-03T10:05:00.000Z';
        return sub('active', subscription.updatedAt);
      }
      if (path.endsWith('/cancel')) {
        subscription.status = 'canceled';
        return {
          ...sub('canceled', '2026-12-03T10:06:00.000Z'),
          tokenApproval: { status: 'revoked' },
        };
      }
      throw new Error(`unexpected POST ${path}`);
    },
  };
  let invoiceBody: any = null;
  function invoice(body?: any) {
    if (body) invoiceBody = body;
    return {
      id: 'inv_1',
      walletId: 'privy_1',
      destinationAddress: owner,
      reference: a,
      token: USDC_MINT,
      paidLate: false,
      amount: invoiceBody.amount,
      status: 'awaiting_payment',
      expiresAt: invoiceBody.expiresAt,
      fulfilledByTransferId: null,
      publicToken: LINK,
    };
  }
  return {
    client,
    posts,
    calls,
    state,
    executes: () => posts.filter((p) => p.path.endsWith('/execute')),
    sends: () => posts.filter((p) => p.path === '/v1/payments/transfers/execute'),
    settle: () => (state.transferStatus = 'finalized'),
    failNextSend: (e: Error) => (state.failSend = e),
  };
}
