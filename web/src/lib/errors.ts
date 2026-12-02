// Every failure the page can meet, sorted into a few kinds, each with plain words and a next step.

export type ErrorKind = 'offline' | 'timeout' | 'bad_request' | 'not_found' | 'too_large' | 'server' | 'bad_response';

export class ApiError extends Error {
  kind: ErrorKind; hint?: string; param?: string; requestId?: string; status?: number;
  constructor(kind: ErrorKind, message: string, extra: { hint?: string; param?: string; requestId?: string; status?: number } = {}) {
    super(message); this.name = 'ApiError'; this.kind = kind; Object.assign(this, extra);
  }
  /** Worth trying again by itself (the service may come back); bad requests will fail the same way. */
  get retryable() { return this.kind === 'offline' || this.kind === 'timeout' || this.kind === 'server'; }
}

const PLAIN: Record<ErrorKind, { message: string; hint: string }> = {
  offline: { message: "The data service isn't reachable.", hint: 'It may be starting or stopped. This page retries by itself.' },
  timeout: { message: 'That took too long.', hint: 'Narrow the picks (a state, a year) and try again.' },
  bad_request: { message: 'The data service did not understand this request.', hint: 'Clear the last pick and try again.' },
  not_found: { message: "That statistic isn't in the data.", hint: 'The link may be old. Pick it again from the columns.' },
  too_large: { message: 'That table is too big to show.', hint: 'Pick fewer places or years.' },
  server: { message: 'The data service hit a problem.', hint: 'If it keeps happening, send the request id below.' },
  bad_response: { message: 'The data service sent something unexpected.', hint: 'Try again.' },
};

const BY_CODE: Record<string, ErrorKind> = {
  bad_param: 'bad_request', unknown_series: 'not_found', not_found: 'not_found', too_large: 'too_large', timeout: 'timeout', internal: 'server',
};

/** Turn a fetch Response that isn't ok into an ApiError, using the server's JSON error when it sent one. */
export async function fromResponse(res: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string; hint?: string; param?: string; request_id?: string } } | undefined;
  try { body = await res.json(); } catch { /* not JSON */ }
  const e = body?.error;
  // A 5xx without our JSON error body came from the dev proxy, not the API: it couldn't reach the service.
  if (res.status >= 500 && !e) return new ApiError('offline', PLAIN.offline.message, { hint: PLAIN.offline.hint, status: res.status });
  const kind: ErrorKind = (e?.code && BY_CODE[e.code]) || (res.status === 504 ? 'timeout' : res.status === 404 ? 'not_found' : res.status === 413 ? 'too_large' : res.status >= 500 ? 'server' : 'bad_request');
  return new ApiError(kind, e?.message || PLAIN[kind].message, { hint: e?.hint || PLAIN[kind].hint, param: e?.param, requestId: e?.request_id, status: res.status });
}

/** Any thrown thing -> ApiError (network failures, timeouts, JSON parse errors). Aborts are returned as null: not errors. */
export function toApiError(err: unknown, signal?: AbortSignal): ApiError | null {
  if (err instanceof ApiError) return err;
  const name = (err as { name?: string })?.name;
  if (name === 'TimeoutError') return new ApiError('timeout', PLAIN.timeout.message, { hint: PLAIN.timeout.hint });
  if (name === 'AbortError' || signal?.aborted) return null;
  if (err instanceof TypeError) return new ApiError('offline', PLAIN.offline.message, { hint: PLAIN.offline.hint }); // fetch network failure
  if (err instanceof SyntaxError) return new ApiError('bad_response', PLAIN.bad_response.message, { hint: PLAIN.bad_response.hint });
  return new ApiError('server', String((err as Error)?.message ?? err), { hint: PLAIN.server.hint });
}
