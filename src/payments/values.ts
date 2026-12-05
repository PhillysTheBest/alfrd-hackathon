export const USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const U64_MAX = (1n << 64n) - 1n;
export const DEMO_MAX = 100n * 1_000_000n;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Expected object');
  return value as Record<string, unknown>;
}
export function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected array');
  return value;
}
export function text(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 4096)
    throw new Error('Expected bounded string');
  return value;
}
export function id(value: unknown): string {
  const s = text(value);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error('Invalid resource or operation ID');
  return s;
}
function base58(value: unknown, bytes: 32 | 64): string {
  const s = text(value);
  if (s.length < bytes || s.length > Math.ceil(bytes * 1.38))
    throw new Error('Invalid base58 length');
  let n = 0n;
  for (const c of s) {
    const digit = BASE58.indexOf(c);
    if (digit < 0) throw new Error('Invalid base58 character');
    n = n * 58n + BigInt(digit);
  }
  let length = 0;
  while (n > 0n) {
    length++;
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== '1') break;
    length++;
  }
  if (length !== bytes) throw new Error('Invalid decoded base58 length');
  return s;
}
export const address = (v: unknown) => base58(v, 32);
export const signature = (v: unknown) => base58(v, 64);
export function rawUnits(v: unknown): bigint {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(v)) throw new Error('Invalid raw units');
  const amount = BigInt(v);
  if (amount > U64_MAX) throw new Error('Amount exceeds u64');
  return amount;
}
export function units(v: unknown): bigint {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/.test(v))
    throw new Error('Use a decimal USDC string with up to six decimals');
  const [whole, fraction = ''] = v.split('.');
  const n = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (n > U64_MAX) throw new Error('Amount exceeds u64');
  return n;
}
export function formatUnits(n: bigint): string {
  if (n < 0n || n > U64_MAX) throw new Error('Invalid amount');
  return `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, '0')}`;
}
export function demoAmount(v: unknown): string {
  const n = units(v);
  if (n === 0n || n > DEMO_MAX) throw new Error('Use 0 < amount <= 100 test USDC');
  return formatUnits(n);
}
export function nullableId(v: unknown): string | null {
  return v === null ? null : id(v);
}
export function nullableSignature(v: unknown): string | null {
  return v === null ? null : signature(v);
}
export function date(v: unknown): string {
  const s = text(v);
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(
    s,
  );
  if (!parts || !Number.isFinite(Date.parse(s))) throw new Error('Expected ISO timestamp');
  const [year, month, day, hour] = parts.slice(1, 5).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  // Date.parse rolls 31 February or hour 24 into a later day instead of rejecting it.
  if (new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day || hour > 23)
    throw new Error('Expected ISO timestamp for a real date and time');
  return s;
}
export function periodHours(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 8760)
    throw new Error('Use a whole billing period of 1-8760 hours');
  return v;
}
// Free text from SDP records, made safe to print in a terminal.
export function note(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return (
    v
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
      .trim()
      .slice(0, 300) || null
  );
}
export function state<const T extends string>(v: unknown, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.some((s) => s === v))
    throw new Error('Unrecognised status; inspect dashboard');
  return v as T;
}
