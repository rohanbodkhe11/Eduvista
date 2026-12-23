/**
 * Reliable per-tab identity and sessionStorage scoping so multiple users
 * (e.g., Class Owner, Teacher, Student) can stay signed in simultaneously
 * across normal browser tabs without overwriting or logging out one another.
 *
 * Handles:
 * - Page refresh (keeps same tabId and sessionStorage token)
 * - Normal new tabs (fresh tabId, clean login screen)
 * - Duplicated tabs (BroadcastChannel ping detects live parent tab and mints a new tabId)
 */

const TAB_ID_KEY = 'eduvista_tab_id';
const PG_SESSION_PREFIX = 'eduvista_tab_session_';
const SB_SESSION_PREFIX = 'eduvista_sb_auth_';
const CHANNEL_NAME = 'eduvista_tab_guard_v1';

let activeTabId: string | null = null;
let guardChannel: BroadcastChannel | null = null;
let initPromise: Promise<string> | null = null;

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function getNavigationType(): string {
  try {
    const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    return entries[0]?.type || 'navigate';
  } catch {
    return 'navigate';
  }
}

function startResponder(tabId: string) {
  if (typeof BroadcastChannel === 'undefined') return;
  if (guardChannel) {
    try {
      guardChannel.close();
    } catch {
      // ignore
    }
  }
  guardChannel = new BroadcastChannel(CHANNEL_NAME);
  guardChannel.onmessage = (event: MessageEvent<{ type?: string; tabId?: string; nonce?: string }>) => {
    const msg = event.data;
    if (msg?.type === 'PING' && msg.tabId === tabId && guardChannel) {
      guardChannel.postMessage({ type: 'PONG', tabId, nonce: msg.nonce });
    }
  };
}

function isTabIdAliveElsewhere(candidateTabId: string): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const nonce = makeId();
    const probe = new BroadcastChannel(CHANNEL_NAME);
    const finish = (alive: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        probe.close();
      } catch {
        // ignore
      }
      resolve(alive);
    };
    probe.onmessage = (event: MessageEvent<{ type?: string; tabId?: string; nonce?: string }>) => {
      if (event.data?.type === 'PONG' && event.data.tabId === candidateTabId && event.data.nonce === nonce) {
        finish(true);
      }
    };
    probe.postMessage({ type: 'PING', tabId: candidateTabId, nonce });
    const timer = setTimeout(() => finish(false), 60);
  });
}

export function getTabIdSync(): string {
  if (activeTabId) return activeTabId;
  if (typeof window === 'undefined') return 'ssr';
  try {
    const existing = window.sessionStorage.getItem(TAB_ID_KEY);
    if (existing) {
      activeTabId = existing;
      return existing;
    }
    const created = makeId();
    window.sessionStorage.setItem(TAB_ID_KEY, created);
    activeTabId = created;
    return created;
  } catch {
    const created = makeId();
    activeTabId = created;
    return created;
  }
}

export function initTabSession(): Promise<string> {
  if (typeof window === 'undefined') return Promise.resolve('ssr');
  if (initPromise) return initPromise;

  initPromise = (async () => {
    let candidate: string | null = null;
    try {
      candidate = window.sessionStorage.getItem(TAB_ID_KEY);
    } catch {
      candidate = null;
    }

    const navType = getNavigationType();
    if (!candidate) {
      const fresh = makeId();
      try {
        window.sessionStorage.setItem(TAB_ID_KEY, fresh);
      } catch {
        // ignore
      }
      activeTabId = fresh;
      startResponder(fresh);
      return fresh;
    }

    // On page refresh or browser back/forward, preserve the tab's own identity & session.
    // On normal navigation (which includes Chrome/Edge/Firefox duplicated tabs cloning sessionStorage),
    // verify no other open tab already owns this tabId.
    if (navType !== 'reload' && navType !== 'back_forward') {
      const aliveElsewhere = await isTabIdAliveElsewhere(candidate);
      if (aliveElsewhere) {
        const fresh = makeId();
        try {
          window.sessionStorage.setItem(TAB_ID_KEY, fresh);
        } catch {
          // ignore
        }
        activeTabId = fresh;
        startResponder(fresh);
        return fresh;
      }
    }

    activeTabId = candidate;
    startResponder(candidate);
    return candidate;
  })();

  return initPromise;
}

export function getSupabaseStorageKey(tabId?: string): string {
  return `${SB_SESSION_PREFIX}${tabId || getTabIdSync()}`;
}

export function getTabPgToken(tabId?: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(`${PG_SESSION_PREFIX}${tabId || getTabIdSync()}`);
  } catch {
    return null;
  }
}

export function setTabPgToken(token: string | null, tabId?: string): void {
  if (typeof window === 'undefined') return;
  const key = `${PG_SESSION_PREFIX}${tabId || getTabIdSync()}`;
  try {
    if (token) {
      window.sessionStorage.setItem(key, token);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearCurrentTabAuthStorage(tabId?: string): void {
  if (typeof window === 'undefined') return;
  const id = tabId || getTabIdSync();
  try {
    window.sessionStorage.removeItem(`${PG_SESSION_PREFIX}${id}`);
    window.sessionStorage.removeItem(`${SB_SESSION_PREFIX}${id}`);
  } catch {
    // ignore
  }
}
