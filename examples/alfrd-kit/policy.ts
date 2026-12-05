import { units } from '../../src/payments/values.ts';

interface SendRequest {
  reference: string;
  destination: string;
  amount: string;
  from: string;
  available: string;
}
interface Verdict {
  ok: boolean;
  notes: string[];
}

// The place a team adds its own rules. The server calls it when a payment is previewed and
// again when it is approved, and sends nothing unless it says ok.
export function review(request: SendRequest): Verdict | Promise<Verdict> {
  const notes: string[] = [];
  if (request.destination === request.from) notes.push('The recipient is this wallet.');
  if (units(request.available) < units(request.amount))
    notes.push('The wallet does not hold enough test USDC.');
  return { ok: notes.length === 0, notes };
}
