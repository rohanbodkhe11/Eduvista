import { useCallback, useEffect, useRef, useState } from 'react';

interface CacheEntry<T> {
  data: T;
  updatedAt: number;
}

/**
 * Tab-scoped, user-scoped in-memory query cache.
 * Lives strictly inside this browser tab's JS memory and is cleared on logout
 * or user switch so one user's data can never appear in another user's tab.
 */
class TabQueryCache {
  private scope = 'anon';
  private entries = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private listeners = new Set<(key: string) => void>();

  setScope(userId: string | null) {
    const next = userId || 'anon';
    if (next !== this.scope) {
      this.scope = next;
      this.entries.clear();
      this.inflight.clear();
      this.emit('*');
    }
  }

  private fullKey(key: string): string {
    return `${this.scope}::${key}`;
  }

  get<T>(key: string): CacheEntry<T> | null {
    const hit = this.entries.get(this.fullKey(key));
    return hit ? (hit as CacheEntry<T>) : null;
  }

  set<T>(key: string, data: T): void {
    const fk = this.fullKey(key);
    if (this.entries.size > 120) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.entries.delete(oldest);
    }
    this.entries.set(fk, { data, updatedAt: Date.now() });
    this.emit(key);
  }

  invalidate(prefix?: string): void {
    if (!prefix) {
      this.entries.clear();
      this.emit('*');
      return;
    }
    const fp = this.fullKey(prefix);
    for (const k of this.entries.keys()) {
      if (k.startsWith(fp)) this.entries.delete(k);
    }
    this.emit(prefix);
  }

  clearAll(): void {
    this.entries.clear();
    this.inflight.clear();
    this.emit('*');
  }

  async fetchDeduped<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const fk = this.fullKey(key);
    const existing = this.inflight.get(fk);
    if (existing && !signal) {
      return existing as Promise<T>;
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        controller.abort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    const promise = fetcher(controller.signal)
      .then((res) => {
        this.set(key, res);
        return res;
      })
      .finally(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (this.inflight.get(fk) === promise) this.inflight.delete(fk);
      });
    if (!signal) {
      this.inflight.set(fk, promise);
    }
    return promise;
  }

  subscribe(fn: (key: string) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(key: string) {
    for (const fn of this.listeners) fn(key);
  }
}

export const queryCache = new TabQueryCache();

export function useDebouncedValue<T>(value: T, delayMs = 280): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export interface UseCachedQueryOptions {
  staleTimeMs?: number;
  enabled?: boolean;
}

export function useCachedQuery<T>(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: UseCachedQueryOptions = {}
) {
  const { staleTimeMs = 30_000, enabled = true } = options;
  const cached = enabled ? queryCache.get<T>(key) : null;
  const [data, setData] = useState<T | null>(cached?.data ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled && !cached);
  const [fetching, setFetching] = useState<boolean>(false);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const runFetch = useCallback(
    async (signal?: AbortSignal, force = false) => {
      if (!enabled) return;
      const existing = queryCache.get<T>(key);
      if (existing && !force) {
        setData(existing.data);
        if (Date.now() - existing.updatedAt < staleTimeMs) {
          setLoading(false);
          return;
        }
      } else if (!existing) {
        setLoading(true);
      }
      setFetching(true);
      setError(null);
      try {
        const result = await queryCache.fetchDeduped(key, (s) => fetcherRef.current(s), signal);
        if (!signal?.aborted) {
          setData(result);
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
        setError(err instanceof Error ? err.message : 'Unable to load data.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setFetching(false);
        }
      }
    },
    [enabled, key, staleTimeMs]
  );

  useEffect(() => {
    const controller = new AbortController();
    const hit = enabled ? queryCache.get<T>(key) : null;
    if (hit) {
      setData(hit.data);
      setLoading(false);
    }
    void runFetch(controller.signal, false);
    return () => controller.abort();
  }, [enabled, key, runFetch]);

  const refetch = useCallback(() => runFetch(undefined, true), [runFetch]);

  return { data, error, loading, fetching, refetch, setData };
}
