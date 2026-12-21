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
