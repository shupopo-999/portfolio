export type AccountUser = {
  id: number;
  username: string;
  role: 'admin' | 'user';
};

export class AccountApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    Object.setPrototypeOf(this, AccountApiError.prototype);
    this.status = status;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
};

const connectionError = 'アカウントサービスに接続できませんでした。時間をおいて再試行してください。';

export async function accountRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  const binary = body instanceof Blob;
  const headers = new Headers({ Accept: 'application/json' });
  if (method !== 'GET') {
    headers.set('Content-Type', binary ? 'application/octet-stream' : 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers,
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      body: binary ? body : JSON.stringify(body),
    });
  } catch {
    throw new AccountApiError(connectionError, 0);
  }

  if (response.ok && response.status === 204) return undefined as T;

  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const message = typeof data?.error === 'string' ? data.error : connectionError;
    throw new AccountApiError(message, response.status);
  }

  return data as T;
}
