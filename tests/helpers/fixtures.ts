import { a, LINK, owner } from './fake-sdp.ts';

// Shared constants for every offline test. The addresses are valid 32-byte base58 keys.
export { a, LINK, owner };
export const b = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
export const c = '4Nd1mBQtrMJVYVfKGEzzwr3sCNrXkWgGBxELDCbZNGWR';
export const sig = '1'.repeat(64);
export const SECRET = 'sf_super-secret-key';
export const wallet = {
  custodyId: 'cwlt_1',
  providerId: 'privy_1',
  address: owner,
  canExecute: true,
};
export const payoutRows = [
  { reference: 'ana', destination: a, amount: '0.50' },
  { reference: 'ben', destination: b, amount: '0.30' },
  { reference: 'cy', destination: c, amount: '0.20' },
];
