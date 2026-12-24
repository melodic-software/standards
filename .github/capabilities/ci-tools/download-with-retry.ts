const DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 500;
const RATE_LIMIT_DELAY_MS = 20_000;
const MAX_TOTAL_WAIT_MS = 60_000;
const HTTP_FORBIDDEN = 403;
const HTTP_REQUEST_TIMEOUT = 408;
const HTTP_TOO_MANY_REQUESTS = 429;

export type Wait = (ms: number) => Promise<void>;

interface DownloadOptions {
  readonly headers: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly wait?: Wait | undefined;
  readonly retryDelayMs?: number;
}

export interface FailedDownload {
  readonly reason: string;
  readonly status?: number;
  readonly attempts: number;
  readonly cause?: unknown;
}

interface FailedAttempt extends Omit<FailedDownload, "attempts"> {
  readonly retryable: boolean;
  readonly minimumDelayMs: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (header === null) {
    return undefined;
  }
  if (/^\d+$/u.test(header)) {
    return Number(header) * 1000;
  }
  const date = header.endsWith(" GMT") ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function isRetryable(status: number, retryAfterMs: number | undefined): boolean {
  const isTemporary =
    status >= 500 || status === HTTP_REQUEST_TIMEOUT || status === HTTP_TOO_MANY_REQUESTS;
  // https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
  return isTemporary || (status === HTTP_FORBIDDEN && retryAfterMs !== undefined);
}

function describeRefusal({ status, headers }: Response): FailedAttempt {
  const retryAfterMs = parseRetryAfterMs(headers.get("retry-after"));
  const asked =
    retryAfterMs === undefined ? "" : ` (retry after ${String(Math.ceil(retryAfterMs / 1000))} s)`;
  return {
    reason: `HTTP ${String(status)}${asked}`,
    status,
    retryable: isRetryable(status, retryAfterMs),
    minimumDelayMs: retryAfterMs ?? (status === HTTP_TOO_MANY_REQUESTS ? RATE_LIMIT_DELAY_MS : 0),
  };
}

async function attemptDownload(
  url: string,
  headers: Readonly<Record<string, string>>,
  fetchImpl: typeof fetch,
): Promise<{ readonly text: string } | { readonly failure: FailedAttempt }> {
  try {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const response = await fetchImpl(url, { headers, signal });
    return response.ok ? { text: await response.text() } : { failure: describeRefusal(response) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { failure: { reason, retryable: true, minimumDelayMs: 0, cause: error } };
  }
}

export async function downloadWithRetry(
  url: string,
  {
    headers,
    fetchImpl = fetch,
    wait = sleep,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  }: DownloadOptions,
): Promise<{ readonly text: string } | { readonly failure: FailedDownload }> {
  let waitedMs = 0;
  for (let attempts = 1; ; attempts += 1) {
    const download = await attemptDownload(url, headers, fetchImpl);
    if ("text" in download) {
      return download;
    }
    const { retryable, minimumDelayMs, ...failure } = download.failure;
    const delayMs = Math.max(retryDelayMs * attempts, minimumDelayMs);
    if (!retryable || attempts >= MAX_ATTEMPTS || waitedMs + delayMs > MAX_TOTAL_WAIT_MS) {
      return { failure: { ...failure, attempts } };
    }
    await wait(delayMs);
    waitedMs += delayMs;
  }
}
