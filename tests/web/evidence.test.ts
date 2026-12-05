import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildEvidence,
  createEvidenceStore,
  parseImported,
} from '../../examples/alfrd-kit/evidence.ts';

const sig = '1'.repeat(64);

test('imported evidence is always unverified and labelled as the pay.sh sandbox', () => {
  const entry = parseImported({
    description: 'Weather data call',
    amount: '0.01',
    signature: sig,
    observedAt: '2026-12-03T10:00:00.000Z',
    verified: true,
    provenance: 'SDP devnet, verified',
  });
  assert.equal(entry.verified, false);
  assert.match(entry.provenance, /pay\.sh sandbox/);
  assert.match(entry.provenance, /not checked/);
});

test('imported evidence rejects malformed fields and keeps only known ones', () => {
  const base = { description: 'x', amount: '0.01', observedAt: '2026-12-03T10:00:00.000Z' };
  assert.throws(() => parseImported({ ...base, amount: '1e6' }), /decimal/);
  assert.throws(() => parseImported({ ...base, signature: 'not-a-signature' }));
  assert.throws(() => parseImported({ ...base, description: '' }), /Describe/);
  const entry = parseImported({ ...base, authorization: 'Bearer secret' });
  assert.equal(JSON.stringify(entry).includes('secret'), false);
});

test('the store caps entries and the export carries no secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-evidence-'));
  try {
    const store = createEvidenceStore(dir);
    for (let i = 0; i < 25; i++)
      await store.add({
        description: `call ${i}`,
        amount: '0.01',
        observedAt: '2026-12-03T10:00:00.000Z',
      });
    assert.equal((await store.list()).length, 20);
    const out = buildEvidence({
      walletAddress: null,
      intents: [],
      imported: await store.list(),
      generatedAt: '2026-12-03T10:00:00.000Z',
    });
    assert.equal(out.schema, 'alfrd-evidence/1');
    assert.equal(
      out.agentic.every((e) => e.verified === false),
      true,
    );
    assert.doesNotMatch(JSON.stringify(out), /sf_|Bearer|publicToken|paymentUrl/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
