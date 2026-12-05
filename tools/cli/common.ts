import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ApiError, createClient } from '../../src/payments/client.ts';
import { id } from '../../src/payments/values.ts';
import { getWallet } from '../../src/payments/wallets.ts';
import { explorer, inspectTransaction } from '../../src/solana/transactions.ts';
import { hint } from './hints.ts';
export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} in .env (see "Start here" in README.md)`);
  return v;
}
export const client = () => createClient(env('SDP_API_KEY'));
export const selectedWallet = (c: ReturnType<typeof client>) =>
  getWallet(c, id(env('SDP_WALLET_ID')));
export function arg(v: string | undefined, usage: string): string {
  if (!v) throw new Error(usage);
  return v;
}
export function print(v: unknown): void {
  console.log(
    JSON.stringify(v, (_k, value) => (typeof value === 'bigint' ? value.toString() : value), 2),
  );
}
export async function file(path: string): Promise<unknown> {
  if ((await stat(path)).size > 32_768) throw new Error('Input too large');
  const source = await readFile(path, 'utf8');
  if (source.includes('"REPLACE"')) throw new Error(`Replace every REPLACE value in ${path}`);
  return JSON.parse(source) as unknown;
}
export function commandLine(usage: string, maximum: number, argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { execute: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  if (positionals.length > maximum) throw new Error(usage);
  return { args: positionals, execute: values.execute };
}
export function approved(execute: boolean): boolean {
  if (!execute) console.log('Preview only: nothing was changed. After reviewing, add --execute.');
  return execute;
}
// A failed chain lookup must not make a submitted payment look like a failed command.
export async function chainEvidence(...input: Parameters<typeof inspectTransaction>) {
  try {
    return await inspectTransaction(...input);
  } catch (e) {
    return {
      status: 'check-unavailable' as const,
      reason: e instanceof Error ? e.message : 'Unknown error',
      explorer: explorer(input[0]),
    };
  }
}
export async function run(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'Unknown error');
    const advice = e instanceof ApiError ? hint(e) : null;
    if (advice) console.error(advice);
    if (e instanceof ApiError && e.outcomeUnknown)
      console.error(
        'Outcome may be unknown. Check original records and do not generate a new operation ID.',
      );
    process.exitCode = 1;
  }
}
