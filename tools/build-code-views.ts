import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Tab {
  label: string;
  file: string;
  start: string;
  explanation?: string;
  highlight?: string[];
  maxLines?: number;
}
// Every code view on the site is cut from the real source by this manifest, so the pages
// cannot drift from the code. Run `npm run build:code` after changing a referenced file.
export const VIEWS: Record<string, Tab[]> = {
  home: [
    {
      label: 'Preview',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(kind === 'transfer'\\)",
      explanation: 'Validate the terms and bind one short-lived approval to the exact payment.',
      highlight: ['review', 'approve\\('],
    },
    {
      label: 'Execute',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(approved.kind === 'transfer'\\)",
      explanation: 'Save the intent first, then send once with the stable operation reference.',
      highlight: ['begin\\(', 'review', 'sendPayment'],
    },
    {
      label: 'Verify',
      file: 'src/solana/transactions.ts',
      start: '^export async function inspectTransaction',
      explanation:
        'Inspect the chain separately from the provider response and payment attribution.',
      highlight: ['getTransaction', 'finalized', 'credited'],
    },
  ],
  quickstart: [
    {
      label: 'CLI',
      file: 'tools/cli/quickstart.ts',
      start: '^await run\\(',
      highlight: ['sendPayment', 'approved\\(execute\\)', 'balance\\('],
    },
    {
      label: 'Payment function',
      file: 'src/payments/transfers.ts',
      start: '^export async function sendPayment',
      highlight: ['operationKey', 'canExecute', 'demoAmount'],
    },
  ],
  approval: [
    {
      label: 'Preview',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(kind === 'transfer'\\)",
      highlight: ['review', 'approve\\('],
    },
    {
      label: 'Execute',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(approved.kind === 'transfer'\\)",
      highlight: ['begin\\(', 'review', 'sendPayment'],
    },
    {
      label: 'Policy',
      file: 'examples/alfrd-kit/policy.ts',
      start: '^export function review',
      highlight: ['notes.push'],
    },
  ],
  readiness: [
    {
      label: 'Readiness',
      file: 'examples/alfrd-kit/readiness.ts',
      start: '^export async function checkReadiness',
      highlight: ['listWallets', 'balance\\('],
    },
  ],
  payouts: [
    {
      label: 'Run a payout',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(approved.kind === 'payout'\\)",
      highlight: ['registerRecipient', 'preparePayout', 'executePayout'],
    },
    {
      label: 'executePayout',
      file: 'src/payments/payouts.ts',
      start: '^export async function executePayout',
      highlight: ['checkRecipient', 'operationKey', 'warningCount'],
    },
    {
      label: 'Recipient',
      file: 'src/payments/recipients.ts',
      start: '^export async function registerRecipient',
      highlight: ['operationKey'],
    },
  ],
  invoices: [
    {
      label: 'Create an invoice',
      file: 'src/payments/invoices.ts',
      start: '^export async function createInvoice',
      highlight: ['operationKey', 'expiresAt'],
    },
    {
      label: 'Keep the link private',
      file: 'examples/alfrd-kit/operations.ts',
      start: "^    if \\(approved.kind === 'invoice'\\)",
      highlight: ['paymentUrl'],
    },
  ],
  subscriptions: [
    {
      label: 'Create',
      file: 'src/payments/subscriptions.ts',
      start: '^export async function createSubscription',
      highlight: ['checkRecipient', 'operationKey'],
    },
    {
      label: 'Activate',
      file: 'src/payments/subscriptions.ts',
      start: '^export async function activateSubscription',
      highlight: ['updatedAt', 'expectedUpdatedAt'],
    },
    {
      label: 'Cancel',
      file: 'src/payments/subscriptions.ts',
      start: '^export async function cancelSubscription',
      highlight: ['tokenApproval'],
    },
  ],
  agentic: [
    {
      label: 'Launcher',
      file: 'integrations/pay-sh/agentic.ts',
      start: '^export function createAgenticCommand',
      highlight: ['inputIsTTY', "'--sandbox'", 'PAY_'],
    },
  ],
  intent: [
    {
      label: 'Save first',
      file: 'examples/alfrd-kit/operations.ts',
      start: '^  async function begin',
      explanation: 'Create or resume the durable intent before making any external payment call.',
      highlight: ['intents.create', 'existing\\('],
    },
    {
      label: 'Canonical terms',
      file: 'examples/alfrd-kit/intents.ts',
      start: '^export function canonical',
      explanation:
        'Canonical terms make changed retries detectable without claiming exactly-once delivery.',
      highlight: ['JSON.stringify', 'sort\\('],
    },
  ],
  money: [
    {
      label: 'Base units',
      file: 'src/payments/values.ts',
      start: '^export function units',
      explanation: 'UI amounts stay decimal strings; payment calculations use bigint base units.',
      highlight: ['rawUnits', 'MAX_USDC_UNITS'],
    },
    {
      label: 'Display amount',
      file: 'src/payments/values.ts',
      start: '^export function formatUnits',
      explanation: 'Formatting converts validated bigint values back to exact decimal text.',
      highlight: ['toString', 'padStart'],
    },
  ],
  chainEvidence: [
    {
      label: 'Inspect transaction',
      file: 'src/solana/transactions.ts',
      start: '^export async function inspectTransaction',
      explanation: 'Chain inspection checks finality and net credit without inventing attribution.',
      highlight: ['getTransaction', 'finalized', 'credited'],
    },
  ],
  evidence: [
    {
      label: 'Sanitised export',
      file: 'examples/alfrd-kit/evidence.ts',
      start: '^export function buildEvidence',
      explanation:
        'The export contains useful operation evidence but no credentials or private payer links.',
      highlight: ['operations', 'imported'],
    },
  ],
};

export interface Excerpt {
  label: string;
  file: string;
  firstLine: number;
  code: string;
  highlight: number[];
  explanation: string;
}

export function cut(source: string, tab: Tab): Omit<Excerpt, 'label' | 'file' | 'explanation'> {
  const lines = source.replace(/^﻿/, '').split(/\r?\n/);
  const first = lines.findIndex((line) => new RegExp(tab.start).test(line));
  if (first < 0) throw new Error(`${tab.file}: no line matches ${tab.start}`);
  const indent = /^ */.exec(lines[first] ?? '')?.[0] ?? '';
  let last = lines.findIndex(
    (line, i) => i > first && (line === `${indent}}` || line === `${indent}});`),
  );
  if (last < 0) last = Math.min(lines.length - 1, first + 40);
  if (tab.maxLines) last = Math.min(last, first + tab.maxLines - 1);
  const block = lines.slice(first, last + 1);
  const common = Math.min(
    ...block.filter((l) => l.trim()).map((l) => /^ */.exec(l)?.[0].length ?? 0),
  );
  const code = block.map((l) => l.slice(common)).join('\n');
  const highlight = block.flatMap((line, i) =>
    (tab.highlight ?? []).some((p) => new RegExp(p).test(line)) ? [i + 1] : [],
  );
  return { firstLine: first + 1, code, highlight };
}

export async function buildExcerpts(root = new URL('../', import.meta.url)) {
  const out: Record<string, Excerpt[]> = {};
  for (const [id, tabs] of Object.entries(VIEWS))
    out[id] = await Promise.all(
      tabs.map(async (tab) => ({
        label: tab.label,
        file: tab.file,
        explanation: tab.explanation ?? 'This excerpt is cut from the real kit source.',
        ...cut(await readFile(new URL(tab.file, root), 'utf8'), tab),
      })),
    );
  return `${JSON.stringify(out, null, 2)}\n`;
}

const OUTPUT = new URL('../examples/alfrd-kit/public/code/excerpts.json', import.meta.url);
// The copyable template cannot import from the example, so its helper file is a verbatim copy.
export const KIT_SOURCE = new URL('../examples/alfrd-kit/public/lib.js', import.meta.url);
export const KIT_COPY = new URL('../templates/shared/kit.js', import.meta.url);

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await mkdir(dirname(fileURLToPath(OUTPUT)), { recursive: true });
  await writeFile(OUTPUT, await buildExcerpts());
  await writeFile(KIT_COPY, await readFile(KIT_SOURCE));
  console.log('Wrote', fileURLToPath(OUTPUT), 'and', fileURLToPath(KIT_COPY));
}
