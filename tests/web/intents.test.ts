import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { a } from '../helpers/fixtures.ts';

test('the intent store round-trips and refuses unsafe or damaged entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-intents-'));
  try {
    const store = createIntentStore(dir);
    const at = '2026-12-01T10:00:00.000Z';
    const entry = {
      schema: 1 as const,
      kind: 'transfer' as const,
      reference: 'Demo_1',
      inputHash: 'abc',
      input: { destination: a, amount: '1.000000' },
      status: 'submitted' as const,
      providerId: null,
      result: null,
      failure: null,
      createdAt: at,
      updatedAt: at,
    };
    await store.write(entry);
    await store.write({ ...entry, reference: 'later', updatedAt: '2026-12-01T11:00:00.000Z' });
    assert.deepEqual(await store.read('transfer', 'demo_1'), entry);
    assert.deepEqual(
      (await store.list(10)).map((o) => o.reference),
      ['later', 'Demo_1'],
    );
    assert.deepEqual((await store.list(1)).length, 1);
    assert.equal(await store.read('transfer', 'absent'), null);
    await assert.rejects(store.read('transfer', '../escape'), /Invalid resource/);
    await assert.rejects(store.write({ ...entry, reference: 'a/b' }), /Invalid resource/);
    await writeFile(join(dir, 'intent-transfer-broken.json'), '{ not json');
    await assert.rejects(store.read('transfer', 'broken'));
    assert.equal((await store.list(10)).length, 2);
    assert.ok((await readdir(dir)).every((name) => !name.endsWith('.tmp')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
