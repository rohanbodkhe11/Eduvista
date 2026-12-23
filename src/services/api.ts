// Centralized API client holding the current tab's Bearer token in memory.
// In tab-scoped mode, sends credentials: 'omit' when a Bearer token is used
// so a shared HttpOnly cookie from another browser tab can never bleed into this tab.
let authToken: string | null = null;
let tabScopedMode = true;
let onUnauthorized: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setTabScopedMode(enabled: boolean) {
  tabScopedMode = enabled;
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

export interface ApiRequestOptions extends RequestInit {
  suppressUnauthorized?: boolean;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { suppressUnauthorized = false, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  headers.set('X-Requested-With', 'EduVista');
  if (tabScopedMode) {
    headers.set('X-EduVista-Tab-Mode', '1');
  }
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
  if (!(fetchOptions.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const credentials: RequestCredentials = tabScopedMode ? 'omit' : 'include';
  const res = await fetch(path, {
    ...fetchOptions,
    headers,
    credentials,
  });
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');

  let payload: Record<string, unknown> = {};
  if (isJson) {
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
  } else if (res.ok) {
    throw new ApiError(
      `API routing error: ${path} returned non-JSON content (${res.status}). Ensure Vercel serverless API routes under /api are deployed.`,
      res.status
    );
  }

  if (!res.ok) {
    if (
      res.status === 401 &&
      !suppressUnauthorized &&
      path !== '/api/auth/login' &&
      path !== '/api/auth/bootstrap' &&
      onUnauthorized
    ) {
      onUnauthorized();
    }
    const fallbackMsg = !isJson
      ? `Server returned non-JSON response (${res.status}). Check API routing and server configuration.`
      : `Request failed (${res.status})`;
    throw new ApiError(String(payload.error || fallbackMsg), res.status);
  }
  return payload as T;
}

export async function apiFetchBlob(
  path: string,
  signal?: AbortSignal
): Promise<{ blob: Blob; contentType: string; filename: string | null }> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'EduVista');
  if (tabScopedMode) {
    headers.set('X-EduVista-Tab-Mode', '1');
  }
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);

  const res = await fetch(path, {
    method: 'GET',
    headers,
    credentials: tabScopedMode ? 'omit' : 'include',
    signal,
  });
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
