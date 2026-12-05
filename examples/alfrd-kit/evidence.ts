import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { date, note, nullableSignature, record, text } from '../../src/payments/values.ts';
import { explorer } from '../../src/solana/transactions.ts';
import { type Intent } from './intents.ts';

export interface ImportedEvidence {
  description: string;
  amount: string;
  signature: string | null;
  observedAt: string;
  verified: false;
  provenance: string;
}
export interface EvidenceStore {
  list(): Promise<ImportedEvidence[]>;
  add(value: unknown): Promise<ImportedEvidence>;
}
const MAX_IMPORTED = 20;
export const SANDBOX_PROVENANCE =
  'pay.sh sandbox (hosted Surfpool, separate from SDP devnet); pasted by the operator, not checked';

// Pasted text is data about a sandbox run. Only a fixed set of fields survives, and it is
// always marked unverified, so it cannot pass for a checked payment.
export function parseImported(value: unknown): ImportedEvidence {
  const r = record(value);
  const amount = text(r.amount);
  if (!/^\d{1,10}(\.\d{1,6})?$/.test(amount)) throw new Error('Amount: use a decimal string');
  const description = note(r.description);
  if (!description) throw new Error('Describe what the agent bought');
  return {
    description: description.slice(0, 200),
    amount,
    signature:
      r.signature === undefined || r.signature === '' ? null : nullableSignature(r.signature),
    observedAt: date(r.observedAt),
    verified: false,
    provenance: SANDBOX_PROVENANCE,
  };
}
export function createEvidenceStore(dir: string): EvidenceStore {
  const path = join(dir, 'agentic-evidence.json');
  const read = async (): Promise<ImportedEvidence[]> => {
    try {
      const data: unknown = JSON.parse(await readFile(path, 'utf8'));
      return Array.isArray(data) ? data.map(parseImported) : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  };
  return {
    list: read,
    async add(value) {
      const entry = parseImported(value);
      const all = [entry, ...(await read())].slice(0, MAX_IMPORTED);
      const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
      await mkdir(dir, { recursive: true });
      await writeFile(temporary, `${JSON.stringify(all, null, 2)}\n`);
      await rename(temporary, path);
      return entry;
    },
  };
}

// Built only from intent fields that are safe to share: no keys, headers or payer links.
export function buildEvidence(input: {
  walletAddress: string | null;
  intents: Intent[];
  imported: ImportedEvidence[];
  generatedAt: string;
}) {
  return {
    schema: 'alfrd-evidence/1',
    generatedAt: input.generatedAt,
    network: 'solana-devnet',
    wallet: input.walletAddress,
    note: 'Provider status is what SDP reported. It is not an on-chain check and not proof of who paid.',
    operations: input.intents.map((i) => ({
      kind: i.kind,
      reference: i.reference,
      status: i.status,
      providerId: i.providerId,
      detail: i.result,
      ...(i.kind === 'transfer'
        ? {
            amount: i.input.amount,
            destination: i.input.destination,
            explorer: typeof i.result?.signature === 'string' ? explorer(i.result.signature) : null,
          }
        : {}),
      verification: 'provider-reported',
      updatedAt: i.updatedAt,
    })),
    agentic: input.imported,
  };
}
