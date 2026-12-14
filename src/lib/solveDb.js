const DB_NAME = 'cubesense-db';
const DB_VERSION = 1;
const STORE_USER_STATE = 'userState';
const STORE_SOLVES = 'solves';
const STORE_TOMBSTONES = 'tombstones';
const TOMBSTONE_GLOBAL_KEY = 'cubesense-deleted-global';

let dbPromise = null;
let idbAvailable = typeof indexedDB !== 'undefined';

// In-memory tombstone cache for synchronous O(1) isSolveDeleted checks
const tombstoneCache = new Map();
const combinedTombstoneCache = new Map();

function userKey(userId) {
  return userId || 'guest';
}

function localStorageKey(userId) {
  return `cubesense-sessions-${userKey(userId)}`;
}

function readLocalStorageJson(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage write failed:', err);
  }
}

function openDb() {
  if (!idbAvailable) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_USER_STATE)) {
          db.createObjectStore(STORE_USER_STATE, { keyPath: 'userKey' });
        }
        if (!db.objectStoreNames.contains(STORE_SOLVES)) {
          const solvesStore = db.createObjectStore(STORE_SOLVES, { keyPath: 'key' });
          solvesStore.createIndex('by_user', 'userKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_TOMBSTONES)) {
          db.createObjectStore(STORE_TOMBSTONES, { keyPath: 'scope' });
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        idbAvailable = false;
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbAvailable = false;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getUserState(userId) {
  const uKey = userKey(userId);
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_USER_STATE, 'readonly');
      const row = await idbRequest(tx.objectStore(STORE_USER_STATE).get(uKey));
      if (row) return row;
    } catch (err) {
      console.warn('IndexedDB getUserState failed, falling back to localStorage:', err);
    }
  }

  const stored = readLocalStorageJson(localStorageKey(userId));
  if (!stored) return null;
  return {
    userKey: uKey,
    activeSessionId: stored.activeSessionId || null,
    sessions: stored.sessions || [],
    lastSyncedAt: stored.lastSyncedAt || null,
    deltaSupported: stored.deltaSupported !== false,
  };
}

export async function saveUserState(userId, state) {
  const uKey = userKey(userId);
  const payload = {
    userKey: uKey,
    activeSessionId: state.activeSessionId || null,
    sessions: state.sessions || [],
    lastSyncedAt: state.lastSyncedAt ?? null,
    deltaSupported: state.deltaSupported !== false,
  };

  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_USER_STATE, 'readwrite');
      await idbRequest(tx.objectStore(STORE_USER_STATE).put(payload));
      return;
    } catch (err) {
      console.warn('IndexedDB saveUserState failed, falling back to localStorage:', err);
    }
  }

  const existing = readLocalStorageJson(localStorageKey(userId)) || {};
  writeLocalStorageJson(localStorageKey(userId), {
    ...existing,
    activeSessionId: payload.activeSessionId,
    sessions: payload.sessions,
    lastSyncedAt: payload.lastSyncedAt,
    deltaSupported: payload.deltaSupported,
  });
}

export async function getAllSolvesBySession(userId) {
  const uKey = userKey(userId);
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_SOLVES, 'readonly');
      const index = tx.objectStore(STORE_SOLVES).index('by_user');
      const rows = await idbRequest(index.getAll(uKey));
      const map = {};
      for (const row of rows || []) {
        map[row.sessionId] = row.solves || [];
      }
      return map;
    } catch (err) {
      console.warn('IndexedDB getAllSolvesBySession failed, falling back to localStorage:', err);
    }
  }

  const stored = readLocalStorageJson(localStorageKey(userId));
  return stored?.solvesBySession || {};
}

export async function saveSessionSolves(userId, sessionId, solves) {
  if (!sessionId) return;
  const uKey = userKey(userId);
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_SOLVES, 'readwrite');
      await idbRequest(
        tx.objectStore(STORE_SOLVES).put({
          key: `${uKey}:${sessionId}`,
          userKey: uKey,
          sessionId,
          solves: solves || [],
        }),
      );
      return;
    } catch (err) {
      console.warn('IndexedDB saveSessionSolves failed, falling back to localStorage:', err);
    }
  }

  const existing = readLocalStorageJson(localStorageKey(userId)) || { solvesBySession: {} };
  writeLocalStorageJson(localStorageKey(userId), {
    ...existing,
    solvesBySession: {
      ...(existing.solvesBySession || {}),
      [sessionId]: solves || [],
    },
  });
}

export async function deleteSessionSolves(userId, sessionId) {
  if (!sessionId) return;
  const uKey = userKey(userId);
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_SOLVES, 'readwrite');
      await idbRequest(tx.objectStore(STORE_SOLVES).delete(`${uKey}:${sessionId}`));
      return;
    } catch (err) {
      console.warn('IndexedDB deleteSessionSolves failed, falling back to localStorage:', err);
    }
  }

  const existing = readLocalStorageJson(localStorageKey(userId));
  if (existing?.solvesBySession?.[sessionId]) {
    const nextSolvesBySession = { ...existing.solvesBySession };
    delete nextSolvesBySession[sessionId];
    writeLocalStorageJson(localStorageKey(userId), {
      ...existing,
      solvesBySession: nextSolvesBySession,
    });
  }
}

export async function saveAllSolvesBySession(userId, solvesBySession) {
  const uKey = userKey(userId);
  const nextMap = solvesBySession || {};
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_SOLVES, 'readwrite');
      const store = tx.objectStore(STORE_SOLVES);
      const existingRows = await idbRequest(store.index('by_user').getAll(uKey));
      const nextKeys = new Set(Object.keys(nextMap));

      for (const row of existingRows || []) {
        if (!nextKeys.has(row.sessionId)) {
          store.delete(row.key);
        }
      }
      for (const sid of nextKeys) {
        store.put({
          key: `${uKey}:${sid}`,
          userKey: uKey,
          sessionId: sid,
          solves: nextMap[sid] || [],
        });
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    } catch (err) {
      console.warn('IndexedDB saveAllSolvesBySession failed, falling back to localStorage:', err);
    }
  }

  const existing = readLocalStorageJson(localStorageKey(userId)) || {};
  writeLocalStorageJson(localStorageKey(userId), {
    ...existing,
    solvesBySession: nextMap,
  });
}

function getScopeKeys(userId) {
  return [
    TOMBSTONE_GLOBAL_KEY,
    'cubesense-deleted-guest',
    userId ? `cubesense-deleted-${userId}` : null,
  ].filter(Boolean);
}

export async function loadTombstones(userId) {
  const scopes = getScopeKeys(userId);
  const db = await openDb();

  if (db) {
    try {
      const tx = db.transaction(STORE_TOMBSTONES, 'readonly');
      const store = tx.objectStore(STORE_TOMBSTONES);
      const results = await Promise.all(scopes.map((scope) => idbRequest(store.get(scope))));
      scopes.forEach((scope, idx) => {
        const ids = results[idx]?.ids || readLocalStorageJson(scope) || [];
        tombstoneCache.set(scope, new Set(ids));
      });
      combinedTombstoneCache.clear();
      return;
    } catch (err) {
      console.warn('IndexedDB loadTombstones failed, falling back to localStorage:', err);
    }
  }

  for (const scope of scopes) {
    const ids = readLocalStorageJson(scope) || [];
    tombstoneCache.set(scope, new Set(ids));
  }
  combinedTombstoneCache.clear();
}

export function getCachedTombstoneSet(userId) {
  const cacheKey = userKey(userId);
  const existing = combinedTombstoneCache.get(cacheKey);
  if (existing) return existing;

  const combined = new Set();
  for (const scope of getScopeKeys(userId)) {
    let set = tombstoneCache.get(scope);
    if (!set) {
      const fromLs = readLocalStorageJson(scope);
      set = new Set(Array.isArray(fromLs) ? fromLs : []);
      tombstoneCache.set(scope, set);
    }
    set.forEach((id) => combined.add(id));
  }
  combinedTombstoneCache.set(cacheKey, combined);
  return combined;
}

export async function saveTombstoneIds(userId, identifiers) {
  if (!identifiers || !identifiers.length) return;
  const scopes = getScopeKeys(userId);

  const updatedByScope = [];
  for (const scope of scopes) {
    let set = tombstoneCache.get(scope);
    if (!set) {
      const fromLs = readLocalStorageJson(scope);
      set = new Set(Array.isArray(fromLs) ? fromLs : []);
    }
    identifiers.forEach((id) => set.add(id));
    const trimmed = Array.from(set).slice(-3000);
    tombstoneCache.set(scope, new Set(trimmed));
    updatedByScope.push({ scope, ids: trimmed });
  }
  combinedTombstoneCache.clear();

  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_TOMBSTONES, 'readwrite');
      const store = tx.objectStore(STORE_TOMBSTONES);
      for (const entry of updatedByScope) {
        store.put(entry);
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    } catch (err) {
      console.warn('IndexedDB saveTombstoneIds failed, falling back to localStorage:', err);
    }
  }

  for (const entry of updatedByScope) {
    writeLocalStorageJson(entry.scope, entry.ids);
  }
}

export async function scrubStoredSolves(predicate) {
  const db = await openDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_SOLVES, 'readwrite');
      const store = tx.objectStore(STORE_SOLVES);
      const rows = await idbRequest(store.getAll());
      for (const row of rows || []) {
        const list = row.solves || [];
        const filtered = list.filter((item) => item && predicate(item));
        if (filtered.length !== list.length) {
          store.put({ ...row, solves: filtered });
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {
      console.warn('IndexedDB scrubStoredSolves failed:', err);
    }
  }
}

export async function migrateFromLocalStorage(userId) {
  const uKey = userKey(userId);
  const db = await openDb();

  // Always hydrate tombstone cache (from IDB or localStorage)
  await loadTombstones(userId);

  if (!db) {
    return;
  }

  try {
    const tx = db.transaction(STORE_USER_STATE, 'readonly');
    const existingState = await idbRequest(tx.objectStore(STORE_USER_STATE).get(uKey));
    if (existingState) {
      return;
    }
  } catch (err) {
    console.warn('IndexedDB migration check failed:', err);
    return;
  }

  // Seed userState & solves from localStorage if present
  const lsData = readLocalStorageJson(localStorageKey(userId));
  if (lsData && (lsData.sessions?.length || lsData.solvesBySession)) {
    await saveUserState(userId, {
      activeSessionId: lsData.activeSessionId || lsData.sessions?.[0]?.id || null,
      sessions: lsData.sessions || [],
      lastSyncedAt: lsData.lastSyncedAt || null,
      deltaSupported: lsData.deltaSupported !== false,
    });
    if (lsData.solvesBySession) {
      await saveAllSolvesBySession(userId, lsData.solvesBySession);
    }
  }

  // Seed tombstones from localStorage if present in IDB yet
  const scopes = getScopeKeys(userId);
  const entriesToSeed = [];
  for (const scope of scopes) {
    const lsIds = readLocalStorageJson(scope);
    if (Array.isArray(lsIds) && lsIds.length) {
      entriesToSeed.push({ scope, ids: lsIds.slice(-3000) });
      tombstoneCache.set(scope, new Set(lsIds.slice(-3000)));
    }
  }
  if (entriesToSeed.length) {
    try {
      const tx = db.transaction(STORE_TOMBSTONES, 'readwrite');
      const store = tx.objectStore(STORE_TOMBSTONES);
      for (const entry of entriesToSeed) {
        const existing = await idbRequest(store.get(entry.scope));
        if (!existing) {
          store.put(entry);
        }
      }
    } catch (err) {
      console.warn('IndexedDB tombstone migration failed:', err);
    }
  }
}
