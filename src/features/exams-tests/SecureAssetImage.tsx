import React, { useEffect, useState } from 'react';
import { ImageOff, Loader2, Maximize2, X } from 'lucide-react';
import { apiFetchBlob } from '../../services/api';

const MAX_CACHED_DIAGRAMS = 220;
const diagramUrlCache = new Map<string, string>();
const diagramInFlight = new Map<string, Promise<string>>();

function touchCachedDiagram(url: string): string | null {
  const existing = diagramUrlCache.get(url);
  if (!existing) return null;
  // Refresh LRU recency
  diagramUrlCache.delete(url);
  diagramUrlCache.set(url, existing);
  return existing;
}

function storeCachedDiagram(url: string, objectUrl: string): void {
  const prev = diagramUrlCache.get(url);
  if (prev && prev !== objectUrl) {
    URL.revokeObjectURL(prev);
  }
  diagramUrlCache.delete(url);
  diagramUrlCache.set(url, objectUrl);
  while (diagramUrlCache.size > MAX_CACHED_DIAGRAMS) {
    const oldestKey = diagramUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = diagramUrlCache.get(oldestKey);
    diagramUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

export function loadSecureAssetUrl(url: string): Promise<string> {
  const cached = touchCachedDiagram(url);
  if (cached) return Promise.resolve(cached);

  const pending = diagramInFlight.get(url);
  if (pending) return pending;

  const promise = apiFetchBlob(url)
    .then(({ blob }) => {
      const objUrl = URL.createObjectURL(blob);
      storeCachedDiagram(url, objUrl);
      return objUrl;
    })
    .finally(() => {
      diagramInFlight.delete(url);
    });

  diagramInFlight.set(url, promise);
  return promise;
}

/**
 * Warms upcoming exam/practice diagrams into the in-memory blob cache in the background
 * with bounded concurrency so clicking Next renders diagrams instantaneously.
 */
export function prefetchSecureAssets(urls: Array<string | null | undefined>, concurrency = 3): void {
  const queue = Array.from(new Set(urls.filter((u): u is string => Boolean(u && u.trim())))).filter(
    (u) => !diagramUrlCache.has(u) && !diagramInFlight.has(u)
  );
  if (queue.length === 0) return;

  let index = 0;
  const worker = async () => {
    while (index < queue.length) {
      const nextUrl = queue[index++];
      try {
        await loadSecureAssetUrl(nextUrl);
      } catch {
        // Best-effort prefetch; component handles visible error state if ever needed
      }
    }
  };
  const workers = Math.min(concurrency, queue.length);
  for (let i = 0; i < workers; i++) {
    void worker();
  }
}

interface SecureAssetImageProps {
  url: string;
  alt: string;
  caption?: string | null;
  className?: string;
  thumbClassName?: string;
}

/**
 * Loads private question diagrams via authenticated fetch (works with HttpOnly cookies AND Bearer headers),
 * caches decoded blob URLs across question transitions for instant switching, and supports click-to-zoom.
 */
export function SecureAssetImage({
  url,
  alt,
  caption,
  className = '',
  thumbClassName = 'max-h-56 w-auto object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white',
}: SecureAssetImageProps) {
  const initialCached = touchCachedDiagram(url);
  const [objectUrl, setObjectUrl] = useState<string | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [error, setError] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const hit = touchCachedDiagram(url);
    if (hit) {
      setObjectUrl(hit);
      setLoading(false);
      setError(false);
      return;
    }

    setLoading(true);
    setError(false);
    setObjectUrl(null);

    loadSecureAssetUrl(url)
      .then((cachedUrl) => {
        if (!active) return;
        setObjectUrl(cachedUrl);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [url]);

  if (loading) {
    return (
      <div className={`inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs text-slate-500 ${className}`}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading diagram...
      </div>
    );
  }

  if (error || !objectUrl) {
    return (
      <div className={`inline-flex items-center gap-2 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs text-slate-500 ${className}`}>
        <ImageOff className="h-3.5 w-3.5" /> Diagram unavailable
      </div>
    );
  }

  return (
    <>
      <figure className={`inline-block max-w-full ${className}`}>
        <div className="group relative inline-block max-w-full">
          <img
            src={objectUrl}
            alt={alt}
            onClick={() => setZoomOpen(true)}
            className={`cursor-zoom-in transition hover:opacity-95 ${thumbClassName}`}
          />
          <button
            type="button"
            onClick={() => setZoomOpen(true)}
            title="Zoom diagram"
            className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md bg-slate-900/70 text-white opacity-0 transition group-hover:opacity-100"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {caption && (
          <figcaption className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {caption}
          </figcaption>
        )}
      </figure>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          onClick={() => setZoomOpen(false)}
        >
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="fixed right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            aria-label="Close diagram zoom"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="max-h-[90vh] max-w-[92vw] overflow-auto rounded-xl bg-white p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <img src={objectUrl} alt={alt} className="max-h-[82vh] max-w-full object-contain mx-auto" />
            {caption && <p className="mt-2 text-center text-xs text-slate-600">{caption}</p>}
          </div>
        </div>
      )}
    </>
  );
}
