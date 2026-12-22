// Centralized API client holding the Bearer token strictly in memory (not localStorage)
let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...options, headers });
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');

  let payload: Record<string, unknown> = {};
  if (isJson) {
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
  } else {
    if (res.ok) {
      throw new ApiError(
        `API routing error: ${path} returned non-JSON content (${res.status}). Ensure Vercel serverless API routes under /api are deployed.`,
        res.status
      );
    }
  }

  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/bootstrap' && onUnauthorized) {
      onUnauthorized();
    }
    const fallbackMsg = !isJson
      ? `Server returned non-JSON response (${res.status}). Check API routing and server configuration.`
      : `Request failed (${res.status})`;
    throw new ApiError(String(payload.error || fallbackMsg), res.status);
  }
  return payload as T;
}

export async function apiFetchBlob(path: string): Promise<{ blob: Blob; contentType: string; filename: string | null }> {
  const headers = new Headers();
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);

  const res = await fetch(path, { method: 'GET', headers });
  if (!res.ok) {
    if (res.status === 401 && onUnauthorized) {
      onUnauthorized();
    }
    let message = `Unable to load file (${res.status})`;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) message = data.error;
      } catch {
        // ignore JSON parse failure
      }
    }
    throw new ApiError(message, res.status);
  }

  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^";]+)"?/i);
  const filename = match ? match[1] : null;
  const blob = await res.blob();
  return { blob, contentType, filename };
}
