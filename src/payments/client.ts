import { createHash } from 'node:crypto';
import { id, record } from './values.ts';

const ORIGIN = 'https://sdp-api-devnet.solana.com';
export type Fetch = typeof fetch;
export class ApiError extends Error {
  readonly status: number | null;
  readonly outcomeUnknown: boolean;
  readonly detail: ErrorDetail;
  constructor(
    message: string,
    status: number | null,
    outcomeUnknown: boolean,
    detail: ErrorDetail = {},
  ) {
    super(message);
    this.status = status;
    this.outcomeUnknown = outcomeUnknown;
    this.detail = detail;
  }
}
interface ErrorDetail {
  code?: string;
  action?: string;
  reason?: string;
  batchId?: string;
  retryAfter?: number;
}
// Only identifier-shaped fields are kept; upstream error text may echo secrets.
function errorDetail(value: unknown, headers: Headers): ErrorDetail {
  const detail: ErrorDetail = {};
  const wait = headers.get('Retry-After');
  if (wait && /^\d{1,5}$/.test(wait)) detail.retryAfter = Number(wait);
  try {
    const error = record(value);
    if (typeof error.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code))
      detail.code = error.code;
    const extra = record(error.details);
    if (typeof extra.action === 'string' && /^[a-z_]{1,40}\.[a-z_]{1,40}$/.test(extra.action))
      detail.action = extra.action;
    if (typeof extra.reason === 'string' && /^[a-z_]{1,80}$/.test(extra.reason))
      detail.reason = extra.reason;
    if (typeof extra.batchId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(extra.batchId))
      detail.batchId = extra.batchId;
  } catch {
    /* No further structured detail. */
  }
  return detail;
}
export async function readJson(response: Response, limit = 2_000_000): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing response body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Response too large');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    reader.releaseLock();
  }
}
export function operationKey(operation: string, scope: string, reference: string): string {
  return createHash('sha256')
    .update(JSON.stringify([id(operation), id(scope), id(reference)]))
    .digest('hex');
}
export interface Client {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown, key?: string): Promise<unknown>;
}
export function createClient(apiKey: string, fetcher: Fetch = fetch): Client {
  if (!apiKey.trim() || /[\r\n]/.test(apiKey)) throw new Error('Set SDP_API_KEY');
  async function request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<unknown> {
    if (!/^\/v1\/[A-Za-z0-9/_-]+$/.test(path)) throw new Error('Invalid API path');
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    };
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    if (key !== undefined) headers['Idempotency-Key'] = id(key);
    const movesState = method === 'POST' && !path.endsWith('/estimate');
    let response: Response;
    try {
      response = await fetcher(`${ORIGIN}${path}`, {
        method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(
        'SDP request failed; inspect original operation before retrying',
        null,
        movesState,
      );
    }
    let envelope: Record<string, unknown>;
    try {
      envelope = record(await readJson(response));
    } catch {
      throw new ApiError(
        `Unreadable SDP response (HTTP ${response.status}); inspect dashboard`,
        response.status,
        movesState,
      );
    }
    if (!response.ok) {
      const detail = errorDetail(envelope.error, response.headers);
      throw new ApiError(
        `${response.status} ${detail.code ?? 'API_ERROR'}`,
        response.status,
        movesState,
        detail,
      );
    }
    if (!Object.hasOwn(envelope, 'data'))
      throw new ApiError('SDP response missing data', response.status, movesState);
    return envelope.data;
  }
  return {
    get: (path) => request('GET', path),
    post: (path, body, key) => request('POST', path, body, key),
  };
}
