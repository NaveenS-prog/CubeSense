import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient';
import {
  deleteSessionSolves,
  getAllSolvesBySession,
  getCachedTombstoneSet,
  getUserState,
  migrateFromLocalStorage,
  saveAllSolvesBySession,
  saveSessionSolves,
  saveTombstoneIds,
  saveUserState,
  scrubStoredSolves,
} from '../lib/solveDb';

const LEGACY_SESSION_ID = 'legacy-default';
const PAGE_SIZE = 1000;
const STANDARD_SOLVE_COLUMNS = 'id, type, raw_time_ms, final_time_ms, penalty, scramble, solved_at, session_id';
const DELTA_SOLVE_COLUMNS = `${STANDARD_SOLVE_COLUMNS}, updated_at, deleted_at`;

function isMissingColumnError(error) {
  if (!error) return false;
  const msg = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`.toLowerCase();
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    msg.includes('updated_at') ||
    msg.includes('deleted_at') ||
    msg.includes('column')
  );
}

function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function isValidUUID(str) {
  return typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str);
}

function createSessionMeta(name, event = '3x3') {
  return {
    id: generateUUID(),
    name,
    event: event || '3x3',
    createdAt: new Date().toISOString(),
  };
}

function storageKey(userId) {
  return `cubesense-sessions-${userId || 'guest'}`;
}

function getTombstoneSet(userId) {
  return getCachedTombstoneSet(userId);
}

function markSolveDeleted(userId, solve) {
  if (!solve) return;
  const identifiers = new Set();

  if (solve.id) identifiers.add(String(solve.id));
  if (solve.localId) identifiers.add(String(solve.localId));
  if (solve.scramble && typeof solve.scramble === 'string' && solve.scramble.trim()) {
    const s = solve.scramble.trim();
    identifiers.add(s);
    identifiers.add(`scramble:${s}`);
  }
  if (solve.solvedAt) {
    identifiers.add(String(solve.solvedAt));
    const epoch = new Date(solve.solvedAt).getTime();
    if (!isNaN(epoch)) {
      identifiers.add(`ts:${epoch}`);
      if (Number.isFinite(solve.finalTime ?? solve.time)) {
        const roundedTime = Math.round(solve.finalTime ?? solve.time);
        identifiers.add(`ts-time:${epoch}-${roundedTime}`);
      }
    }
  }
  if (solve.solvedAt && Number.isFinite(solve.finalTime ?? solve.time)) {
    const roundedTime = Math.round(solve.finalTime ?? solve.time);
    identifiers.add(`${solve.solvedAt}-${roundedTime}`);
    identifiers.add(`${solve.solvedAt}-${solve.finalTime ?? solve.time}`);
  }

  saveTombstoneIds(userId, Array.from(identifiers));
}

function isSameSolve(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (a.localId && b.localId && String(a.localId) === String(b.localId)) return true;
  if (a.id && b.localId && String(a.id) === String(b.localId)) return true;
  if (a.localId && b.id && String(a.localId) === String(b.id)) return true;
  if (a.scramble && b.scramble && a.scramble.trim() === b.scramble.trim()) return true;
  if (a.solvedAt && b.solvedAt) {
    const diff = Math.abs(new Date(a.solvedAt).getTime() - new Date(b.solvedAt).getTime());
    if (diff < 1500) return true;
  }
  return false;
}

function isSolveDeleted(userId, solve) {
  if (!solve) return false;
  const set = getTombstoneSet(userId);

  if (solve.id && set.has(String(solve.id))) return true;
  if (solve.localId && set.has(String(solve.localId))) return true;

  if (solve.scramble && typeof solve.scramble === 'string' && solve.scramble.trim()) {
    const s = solve.scramble.trim();
    if (set.has(s) || set.has(`scramble:${s}`)) return true;
  }

  if (solve.solvedAt) {
    if (set.has(String(solve.solvedAt))) return true;
    const epoch = new Date(solve.solvedAt).getTime();
    if (!isNaN(epoch)) {
      if (set.has(`ts:${epoch}`)) return true;
      if (Number.isFinite(solve.finalTime ?? solve.time)) {
        const roundedTime = Math.round(solve.finalTime ?? solve.time);
        if (set.has(`ts-time:${epoch}-${roundedTime}`)) return true;
      }
    }
  }

  if (solve.solvedAt && Number.isFinite(solve.finalTime ?? solve.time)) {
    const roundedTime = Math.round(solve.finalTime ?? solve.time);
    if (set.has(`${solve.solvedAt}-${roundedTime}`)) return true;
    if (set.has(`${solve.solvedAt}-${solve.finalTime ?? solve.time}`)) return true;
  }

  return false;
}

function scrubAllLocalStorage(userId, record) {
  scrubStoredSolves((item) => !isSolveDeleted(userId, item) && !(record && isSameSolve(item, record)));
  try {
    if (typeof localStorage === 'undefined') return;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('cubesense-sessions-')) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const stored = JSON.parse(raw);
        if (stored?.solvesBySession) {
          let modified = false;
          const scrubbed = {};
          for (const sid of Object.keys(stored.solvesBySession)) {
            const list = stored.solvesBySession[sid] || [];
            const filtered = list.filter((item) => {
              if (!item) return false;
              if (isSolveDeleted(userId, item)) return false;
              if (record && isSameSolve(item, record)) return false;
              return true;
            });
            if (filtered.length !== list.length) {
              modified = true;
            }
            scrubbed[sid] = filtered;
          }
          if (modified) {
            localStorage.setItem(key, JSON.stringify({ ...stored, solvesBySession: scrubbed }));
          }
        }
      }
    }
  } catch (err) {
    console.warn('Scrubbing localStorage failed:', err);
  }
}

function readLocal(userId) {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore corrupt storage
  }
  return null;
}

function writeLocal(userId, payload) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(payload));
  } catch (err) {
    console.warn('Unable to persist session state to localStorage:', err);
  }
}

function dbRowToRecord(row) {
  if (!row) return null;
  let formattedDate = '';
  try {
    if (row.solved_at) {
      formattedDate = new Date(row.solved_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
  } catch {
    formattedDate = '';
  }

  return {
    id: row.id,
    type: row.type || 'solve',
    event: row.event || '3x3',
    penalty: row.penalty || null,
    time: row.raw_time_ms ?? row.final_time_ms,
    finalTime: row.final_time_ms ?? row.raw_time_ms,
    scramble: row.scramble || '',
    date: formattedDate,
    solvedAt: row.solved_at || new Date().toISOString(),
    sessionId: row.session_id,
  };
}

function mergeSolvesByKey(cloudSolves, localSolves, userId) {
  const byKey = new Map();

  [...localSolves, ...cloudSolves].forEach((solve) => {
    if (!solve || isSolveDeleted(userId, solve)) return;
    const key = solve.id || solve.localId || solve.scramble || `${solve.solvedAt}-${solve.finalTime}`;
    const existing = byKey.get(key);
    if (!existing || (solve.id && !existing.id)) {
      byKey.set(key, solve);
    }
  });

  return [...byKey.values()].sort(
    (a, b) => new Date(b.solvedAt).getTime() - new Date(a.solvedAt).getTime(),
  );
}

function deduplicateSessions(sessionsList, solvesBySession = {}, activeId = null, userId = null) {
  const byName = new Map();
  const dedupedSessions = [];
  const duplicates = [];
  const nextSolvesBySession = { ...solvesBySession };
  let nextActiveId = activeId;

  for (const session of sessionsList || []) {
    if (!session) continue;
    const key = (session.name || '').trim();
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, session);
      dedupedSessions.push(session);
    } else {
      duplicates.push({ primary: existing, dup: session });
      const merged = mergeSolvesByKey(
        nextSolvesBySession[session.id] || [],
        nextSolvesBySession[existing.id] || [],
        userId,
      );
      nextSolvesBySession[existing.id] = merged;
      delete nextSolvesBySession[session.id];
      if (nextActiveId === session.id) {
        nextActiveId = existing.id;
      }
    }
  }

  return {
    sessions: dedupedSessions,
    solvesBySession: nextSolvesBySession,
    activeId: nextActiveId,
    duplicates,
  };
}

export function useTimerSessions(authSession) {
  const userId = authSession?.user?.id;
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [solves, setSolves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cloudSessionsEnabled, setCloudSessionsEnabled] = useState(false);

  const activeSessionIdRef = useRef(activeSessionId);
  useEffect(() => { activeSessionIdRef.current = activeSessionId; }, [activeSessionId]);
  const sessionsRef = useRef(sessions);
  useEffect(() => { sessionsRef.current = sessions; }, [sessions]);
  const solvesBySessionRef = useRef({});
  const lastSyncedAtRef = useRef(null);
  const deltaSupportedRef = useRef(true);
  const sessionEventSupportedRef = useRef(true);
  const lastActiveByEventRef = useRef({});

  const persistLocal = useCallback((nextSessions, nextActiveId, nextSolvesBySession, options = {}) => {
    const map = nextSolvesBySession || {};
    solvesBySessionRef.current = map;
    if (options.lastSyncedAt !== undefined) {
      lastSyncedAtRef.current = options.lastSyncedAt;
    }
    if (options.deltaSupported !== undefined) {
      deltaSupportedRef.current = options.deltaSupported;
    }

    saveUserState(userId, {
      activeSessionId: nextActiveId,
      sessions: nextSessions,
      lastSyncedAt: lastSyncedAtRef.current,
      deltaSupported: deltaSupportedRef.current,
    });

    if (options.changedSessionId) {
      saveSessionSolves(userId, options.changedSessionId, map[options.changedSessionId] || []);
    } else {
      saveAllSolvesBySession(userId, map);
    }
  }, [userId]);

  const applySessionState = useCallback((nextSessions, nextActiveId, nextSolves, solvesBySession, options = {}) => {
    sessionsRef.current = nextSessions;
    activeSessionIdRef.current = nextActiveId;
    const active = nextSessions.find((s) => s.id === nextActiveId);
    if (active?.id) {
      lastActiveByEventRef.current[active.event || '3x3'] = active.id;
    }
    setSessions(nextSessions);
    setActiveSessionId(nextActiveId);
    setSolves(nextSolves);
    persistLocal(nextSessions, nextActiveId, solvesBySession, options);
  }, [persistLocal]);

  const loadFromLocal = useCallback(async () => {
    await migrateFromLocalStorage(userId);
    let stored = await getUserState(userId);
    let storedSolvesBySession = await getAllSolvesBySession(userId);

    // If signed in, but no user sessions exist yet, check guest storage and migrate them
    if (userId && (!stored || !stored.sessions?.length)) {
      await migrateFromLocalStorage('guest');
      const guestState = await getUserState('guest');
      const guestSolves = await getAllSolvesBySession('guest');
      if (guestState?.sessions?.length) {
        stored = guestState;
        storedSolvesBySession = guestSolves;
      } else {
        const legacyGuest = readLocal('guest');
        if (legacyGuest?.sessions?.length) {
          stored = legacyGuest;
          storedSolvesBySession = legacyGuest.solvesBySession || {};
        }
      }
    }

    if (stored?.sessions?.length) {
      const normalizedSessions = stored.sessions.map((s) => ({
        ...s,
        event: s.event || '3x3',
      }));
      const matchingSid = normalizedSessions.find((s) => s.id === stored.activeSessionId)?.id;
      const sid = matchingSid || normalizedSessions[0].id;

      const cleanSolvesBySession = {};
      for (const sId of Object.keys(storedSolvesBySession || {})) {
        cleanSolvesBySession[sId] = (storedSolvesBySession[sId] || []).filter(
          (s) => !isSolveDeleted(userId, s)
        );
      }

      const deduped = deduplicateSessions(normalizedSessions, cleanSolvesBySession, sid, userId);
      const nextSid = deduped.activeId || deduped.sessions[0]?.id || sid;
      const cleanSolves = deduped.solvesBySession[nextSid] || [];

      lastSyncedAtRef.current = stored.lastSyncedAt || null;
      deltaSupportedRef.current = stored.deltaSupported !== false;

      applySessionState(
        deduped.sessions,
        nextSid,
        cleanSolves,
        deduped.solvesBySession,
        { lastSyncedAt: lastSyncedAtRef.current, deltaSupported: deltaSupportedRef.current },
      );
      return {
        activeSessionId: nextSid,
        sessions: deduped.sessions,
        solvesBySession: deduped.solvesBySession,
        lastSyncedAt: lastSyncedAtRef.current,
        deltaSupported: deltaSupportedRef.current,
      };
    }

    const initial = createSessionMeta('New Session');
    const empty = { [initial.id]: [] };
    lastSyncedAtRef.current = null;
    deltaSupportedRef.current = true;
    applySessionState([initial], initial.id, [], empty, { lastSyncedAt: null, deltaSupported: true });
    return {
      activeSessionId: initial.id,
      sessions: [initial],
      solvesBySession: empty,
      lastSyncedAt: null,
      deltaSupported: true,
    };
  }, [userId, applySessionState]);

  const fetchCloudSolves = useCallback(async (sessionId, includeLegacy = true) => {
    if (!isSupabaseConfigured || !userId) return { data: [], error: null };

    let query = supabase
      .from('solves')
      .select('id, type, raw_time_ms, final_time_ms, penalty, scramble, solved_at, session_id')
      .eq('user_id', userId)
      .order('solved_at', { ascending: false });

    const hasValidUuid = isValidUUID(sessionId);
    if (hasValidUuid && includeLegacy) {
      query = query.or(`session_id.eq.${sessionId},session_id.is.null`);
    } else if (hasValidUuid) {
      query = query.eq('session_id', sessionId);
    }

    const { data, error } = await query;
    return { data: (data || []).map(dbRowToRecord), error };
  }, [userId]);

  const backfillLegacySolves = useCallback(async (sessionId) => {
    if (!isSupabaseConfigured || !userId || !sessionId || sessionId === LEGACY_SESSION_ID) return;

    await supabase
      .from('solves')
      .update({ session_id: sessionId })
      .eq('user_id', userId)
      .is('session_id', null);
  }, [userId]);

  const uploadMissingLocalSolves = useCallback(async (sessionId, mergedSolves, withSessionId = false) => {
    if (!isSupabaseConfigured || !userId) return mergedSolves;

    const activeSolves = (mergedSolves || []).filter((s) => !isSolveDeleted(userId, s));
    if (activeSolves.every((s) => s.id && isValidUUID(s.id))) {
      return activeSolves;
    }

    const uploaded = await Promise.all(activeSolves.map(async (solve) => {
      if (solve.id && isValidUUID(solve.id)) return solve;

      const payload = {
        user_id: userId,
        type: solve.type,
        raw_time_ms: Number.isFinite(solve.time) ? Math.round(solve.time) : null,
        final_time_ms: Number.isFinite(solve.finalTime) ? Math.round(solve.finalTime) : null,
        penalty: solve.penalty,
        scramble: solve.scramble,
        solved_at: solve.solvedAt || new Date().toISOString(),
      };

      if (withSessionId && sessionId && sessionId !== LEGACY_SESSION_ID) {
        payload.session_id = sessionId;
      }

      let { data, error } = await supabase.from('solves').insert(payload).select().single();

      if (error && payload.session_id) {
        const fallback = { ...payload };
        delete fallback.session_id;
        ({ data, error } = await supabase.from('solves').insert(fallback).select().single());
      }

      if (error) {
        console.warn('Unable to upload local solve:', error);
        return solve;
      }

      return dbRowToRecord(data);
    }));

    return uploaded.sort(
      (a, b) => new Date(b.solvedAt).getTime() - new Date(a.solvedAt).getTime(),
    );
  }, [userId]);

  const fetchAllCloudSolvesPaginated = useCallback(async () => {
    if (!isSupabaseConfigured || !userId) return { rows: [], error: null };

    let useDeltaCols = deltaSupportedRef.current !== false;
    let rows = [];
    let offset = 0;

    while (true) {
      const cols = useDeltaCols ? DELTA_SOLVE_COLUMNS : STANDARD_SOLVE_COLUMNS;
      const { data, error } = await supabase
        .from('solves')
        .select(cols)
        .eq('user_id', userId)
        .order('solved_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) {
        if (useDeltaCols && isMissingColumnError(error)) {
          useDeltaCols = false;
          deltaSupportedRef.current = false;
          rows = [];
          offset = 0;
          continue;
        }
        return { rows, error };
      }

      if (data?.length) {
        rows.push(...data);
      }
      if (!data || data.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }

    return { rows, error: null };
  }, [userId]);

  const fetchDeltaCloudSolves = useCallback(async (sinceIso) => {
    if (!isSupabaseConfigured || !userId || !sinceIso) return { rows: [], error: null, unsupported: false };

    const rows = [];
    let offset = 0;

    while (true) {
      const { data, error } = await supabase
        .from('solves')
        .select(DELTA_SOLVE_COLUMNS)
        .eq('user_id', userId)
        .gte('updated_at', sinceIso)
        .order('updated_at', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) {
        if (isMissingColumnError(error)) {
          deltaSupportedRef.current = false;
          return { rows: [], error: null, unsupported: true };
        }
        return { rows, error, unsupported: false };
      }

      if (data?.length) {
        rows.push(...data);
      }
      if (!data || data.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }

    return { rows, error: null, unsupported: false };
  }, [userId]);

  const softOrHardDeleteSolves = useCallback(async (applyFilter) => {
    if (!isSupabaseConfigured || !userId) return { error: null };
    const now = new Date().toISOString();

    if (deltaSupportedRef.current !== false) {
      const { error } = await applyFilter(
        supabase.from('solves').update({ deleted_at: now, updated_at: now }).eq('user_id', userId),
      );
      if (!error) return { error: null };
      if (!isMissingColumnError(error)) {
        return { error };
      }
      deltaSupportedRef.current = false;
    }

    return await applyFilter(
      supabase.from('solves').delete().eq('user_id', userId),
    );
  }, [userId]);

  useEffect(() => {
    let isMounted = true;

    const load = async () => {
      const localState = await loadFromLocal();
      if (isMounted) setLoading(false);

      if (!isSupabaseConfigured || !userId) {
        return;
      }

      const local = localState;
      const localSolvesForSession = local?.solvesBySession?.[local?.activeSessionId] || [];

      let { data: sessionRows, error: sessionError } = await supabase
        .from('timing_sessions')
        .select('id, name, created_at, event')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });

      if (sessionError && isMissingColumnError(sessionError)) {
        sessionEventSupportedRef.current = false;
        ({ data: sessionRows, error: sessionError } = await supabase
          .from('timing_sessions')
          .select('id, name, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }));
      }

      if (!isMounted) return;

      if (sessionError) {
        console.warn('Sessions table unavailable, loading solves by user:', sessionError.message);
        setCloudSessionsEnabled(false);

        const legacySession = {
          id: LEGACY_SESSION_ID,
          name: 'All Solves',
          createdAt: new Date().toISOString(),
        };

        const { rows: allSolves, error: solveError } = await fetchAllCloudSolvesPaginated();

        if (solveError) {
          console.warn('Unable to load cloud solves:', solveError);
          return;
        }

        const cloudSolves = [];
        for (const row of allSolves || []) {
          if (row.deleted_at) {
            markSolveDeleted(userId, {
              id: row.id,
              scramble: row.scramble,
              solvedAt: row.solved_at,
              finalTime: row.final_time_ms,
              time: row.raw_time_ms,
            });
            continue;
          }
          const rec = dbRowToRecord(row);
          if (rec) cloudSolves.push(rec);
        }

        const merged = mergeSolvesByKey(cloudSolves, localSolvesForSession, userId);
        const synced = await uploadMissingLocalSolves(LEGACY_SESSION_ID, merged, false);
        const solvesBySession = { [LEGACY_SESSION_ID]: synced };
        const syncedAt = new Date().toISOString();

        if (isMounted) {
          applySessionState([legacySession], LEGACY_SESSION_ID, synced, solvesBySession, {
            lastSyncedAt: syncedAt,
            deltaSupported: deltaSupportedRef.current,
          });
        }
        return;
      }

      setCloudSessionsEnabled(true);

      const localEventById = new Map((local?.sessions || []).map((s) => [s.id, s.event]));
      let nextSessions = sessionRows?.map((row) => ({
        id: row.id,
        name: row.name,
        event: row.event || localEventById.get(row.id) || '3x3',
        createdAt: row.created_at,
      })) || [];

      let nextActiveId = local?.activeSessionId;

      if (!nextSessions.length) {
        const created = createSessionMeta('New Session', '3x3');
        const insertRow = sessionEventSupportedRef.current
          ? { id: created.id, user_id: userId, name: created.name, event: created.event }
          : { id: created.id, user_id: userId, name: created.name };

        let { data: inserted, error: insertError } = await supabase
          .from('timing_sessions')
          .insert(insertRow)
          .select(sessionEventSupportedRef.current ? 'id, name, created_at, event' : 'id, name, created_at')
          .single();

        if (insertError && sessionEventSupportedRef.current && isMissingColumnError(insertError)) {
          sessionEventSupportedRef.current = false;
          ({ data: inserted, error: insertError } = await supabase
            .from('timing_sessions')
            .insert({ id: created.id, user_id: userId, name: created.name })
            .select('id, name, created_at')
            .single());
        }

        if (insertError) {
          console.warn('Unable to create cloud session:', insertError);
          setCloudSessionsEnabled(false);
          return;
        }

        nextSessions = [{
          id: inserted.id,
          name: inserted.name,
          event: inserted.event || created.event || '3x3',
          createdAt: inserted.created_at,
        }];
        nextActiveId = inserted.id;
      }

      const deduped = deduplicateSessions(nextSessions, local?.solvesBySession || {}, nextActiveId, userId);
      nextSessions = deduped.sessions;
      nextActiveId = deduped.activeId;
      const dedupedLocalSolvesBySession = deduped.solvesBySession;

      if (deduped.duplicates.length) {
        await Promise.all(
          deduped.duplicates
            .filter(({ primary, dup }) => isValidUUID(dup.id) && isValidUUID(primary.id))
            .map(async ({ primary, dup }) => {
              try {
                await supabase
                  .from('solves')
                  .update({ session_id: primary.id })
                  .eq('session_id', dup.id)
                  .eq('user_id', userId);
                await supabase
                  .from('timing_sessions')
                  .delete()
                  .eq('id', dup.id)
                  .eq('user_id', userId);
              } catch (err) {
                console.warn('Unable to deduplicate cloud session:', err);
              }
            }),
        );
      }

      if (!nextActiveId || !nextSessions.some((s) => s.id === nextActiveId)) {
        nextActiveId = nextSessions[0].id;
      }

      const lastSyncedAt = local?.lastSyncedAt || null;
      let deltaRows = null;
      let usedDelta = false;

      if (lastSyncedAt && deltaSupportedRef.current !== false) {
        const [, deltaResult] = await Promise.all([
          backfillLegacySolves(nextActiveId),
          fetchDeltaCloudSolves(lastSyncedAt),
        ]);
        if (!deltaResult.unsupported && !deltaResult.error) {
          deltaRows = deltaResult.rows;
          usedDelta = true;
        } else if (deltaResult.error) {
          console.warn('Delta sync failed, falling back to full sync:', deltaResult.error);
        }
      }

      const solvesBySession = { ...dedupedLocalSolvesBySession };

      if (usedDelta) {
        const deltaUpsertsBySession = {};
        const deletedIds = new Set();

        for (const row of deltaRows || []) {
          if (row.deleted_at) {
            if (row.id) deletedIds.add(String(row.id));
            markSolveDeleted(userId, {
              id: row.id,
              scramble: row.scramble,
              solvedAt: row.solved_at,
              finalTime: row.final_time_ms,
              time: row.raw_time_ms,
            });
            continue;
          }
          const rec = dbRowToRecord(row);
          if (!rec) continue;
          const sid = rec.sessionId || nextActiveId;
          if (!deltaUpsertsBySession[sid]) deltaUpsertsBySession[sid] = [];
          deltaUpsertsBySession[sid].push(rec);
        }

        await Promise.all(
          nextSessions.map(async (s) => {
            const existingLocal = (solvesBySession[s.id] || []).filter(
              (item) => item && !deletedIds.has(String(item.id)) && !isSolveDeleted(userId, item),
            );
            const deltaForSid = deltaUpsertsBySession[s.id] || [];
            const merged = mergeSolvesByKey(deltaForSid, existingLocal, userId);
            solvesBySession[s.id] = await uploadMissingLocalSolves(s.id, merged, s.id !== LEGACY_SESSION_ID);
          }),
        );
      } else {
        const [, { rows: allCloudRows, error: solveError }] = await Promise.all([
          backfillLegacySolves(nextActiveId),
          fetchAllCloudSolvesPaginated(),
        ]);

        if (solveError) {
          console.warn('Unable to load solves:', solveError);
        }

        const cloudBySession = {};
        for (const row of allCloudRows || []) {
          if (row.deleted_at) {
            markSolveDeleted(userId, {
              id: row.id,
              scramble: row.scramble,
              solvedAt: row.solved_at,
              finalTime: row.final_time_ms,
              time: row.raw_time_ms,
            });
            continue;
          }
          const rec = dbRowToRecord(row);
          if (!rec) continue;
          const sid = rec.sessionId || nextActiveId;
          if (!cloudBySession[sid]) cloudBySession[sid] = [];
          cloudBySession[sid].push(rec);
        }

        await Promise.all(
          nextSessions.map(async (s) => {
            const localForSid = dedupedLocalSolvesBySession[s.id] || [];
            const cloudForSid = cloudBySession[s.id] || [];
            const merged = mergeSolvesByKey(cloudForSid, localForSid, userId);
            solvesBySession[s.id] = await uploadMissingLocalSolves(s.id, merged, s.id !== LEGACY_SESSION_ID);
          }),
        );
      }

      const activeSolves = solvesBySession[nextActiveId] || [];
      const syncedAt = new Date().toISOString();

      if (isMounted) {
        applySessionState(nextSessions, nextActiveId, activeSolves, solvesBySession, {
          lastSyncedAt: syncedAt,
          deltaSupported: deltaSupportedRef.current,
        });
      }
    };

    load();

    return () => {
      isMounted = false;
    };
  }, [
    userId,
    loadFromLocal,
    applySessionState,
    fetchAllCloudSolvesPaginated,
    fetchDeltaCloudSolves,
    backfillLegacySolves,
    uploadMissingLocalSolves,
  ]);

  const switchSession = useCallback(async (sessionId) => {
    if (sessionId === (activeSessionIdRef.current || activeSessionId)) return;

    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;
    const cached = solvesBySessionRef.current?.[sessionId]
      ?? readLocal(userId)?.solvesBySession?.[sessionId]
      ?? [];
    const cleanLocalSolves = cached.filter((s) => !isSolveDeleted(userId, s));
    const optimisticSolvesBySession = {
      ...(solvesBySessionRef.current || {}),
      [sessionId]: cleanLocalSolves,
    };

    // Apply cached solves synchronously for 0ms instant switch
    applySessionState(curSessions, sessionId, cleanLocalSolves, optimisticSolvesBySession, {
      changedSessionId: sessionId,
    });

    if (!isSupabaseConfigured || !userId) {
      return;
    }

    const { data: cloudSolves, error } = await fetchCloudSolves(
      sessionId === LEGACY_SESSION_ID ? null : sessionId,
      false,
    );

    if (error) {
      console.warn('Unable to load session solves:', error);
      return;
    }

    const merged = mergeSolvesByKey(cloudSolves || [], cleanLocalSolves, userId);
    const synced = await uploadMissingLocalSolves(
      sessionId,
      merged,
      cloudSessionsEnabled && sessionId !== LEGACY_SESSION_ID,
    );

    if (activeSessionIdRef.current && activeSessionIdRef.current !== sessionId) return;

    const hasDiff =
      synced.length !== cleanLocalSolves.length ||
      synced.some(
        (s, i) =>
          (s.id || s.localId) !== (cleanLocalSolves[i]?.id || cleanLocalSolves[i]?.localId) ||
          s.penalty !== cleanLocalSolves[i]?.penalty,
      );

    if (hasDiff) {
      const solvesBySession = {
        ...(solvesBySessionRef.current || optimisticSolvesBySession),
        [sessionId]: synced,
      };
      const latestSessions = sessionsRef.current?.length ? sessionsRef.current : curSessions;
      applySessionState(latestSessions, sessionId, synced, solvesBySession, {
        changedSessionId: sessionId,
      });
    }
  }, [
    activeSessionId,
    sessions,
    userId,
    cloudSessionsEnabled,
    applySessionState,
    fetchCloudSolves,
    uploadMissingLocalSolves,
  ]);

  const createSession = useCallback(async (event = '3x3', customName) => {
    const normalizedEvent = typeof event === 'string' && event.trim() ? event.trim() : '3x3';
    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;
    let name = typeof customName === 'string' && customName.trim() ? customName.trim() : '';
    if (!name) {
      let n = curSessions.length + 1;
      while (curSessions.some((s) => (s.name || '').trim() === `Session ${n}`)) {
        n += 1;
      }
      name = `Session ${n}`;
    }
    const meta = createSessionMeta(name, normalizedEvent);
    const nextSessions = [...curSessions, meta];

    const solvesBySession = {
      ...(solvesBySessionRef.current || {}),
      [meta.id]: [],
    };

    applySessionState(nextSessions, meta.id, [], solvesBySession, {
      changedSessionId: meta.id,
    });

    if (isSupabaseConfigured && userId && cloudSessionsEnabled) {
      const insertRow = sessionEventSupportedRef.current
        ? { id: meta.id, user_id: userId, name: meta.name, event: meta.event }
        : { id: meta.id, user_id: userId, name: meta.name };

      let { error } = await supabase
        .from('timing_sessions')
        .insert(insertRow);

      if (error && sessionEventSupportedRef.current && isMissingColumnError(error)) {
        sessionEventSupportedRef.current = false;
        ({ error } = await supabase
          .from('timing_sessions')
          .insert({ id: meta.id, user_id: userId, name: meta.name }));
      }

      if (error) {
        console.warn('Unable to create cloud session:', error);
      }
    }

    return meta;
  }, [sessions, userId, cloudSessionsEnabled, applySessionState]);

  const switchOrCreateEventSession = useCallback(async (event = '3x3', defaultName) => {
    const normalizedEvent = typeof event === 'string' && event.trim() ? event.trim() : '3x3';
    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;
    const lastId = lastActiveByEventRef.current[normalizedEvent];
    let match = lastId
      ? curSessions.find((s) => s.id === lastId && (s.event || '3x3') === normalizedEvent)
      : null;
    if (!match) {
      match = curSessions.find((s) => (s.event || '3x3') === normalizedEvent);
    }
    if (match) {
      await switchSession(match.id);
      return match;
    }
    return await createSession(normalizedEvent, defaultName || normalizedEvent);
  }, [sessions, switchSession, createSession]);

  const addSolve = useCallback(async (record) => {
    let currentSessionId = activeSessionIdRef.current || activeSessionId;
    let currentSessions = (sessionsRef.current?.length ? sessionsRef.current : sessions);

    if (!currentSessionId || !currentSessions.length) {
      const local = readLocal(userId);
      if (local?.activeSessionId && local?.sessions?.length) {
        currentSessionId = local.activeSessionId;
        currentSessions = local.sessions;
        setSessions(currentSessions);
        setActiveSessionId(currentSessionId);
      } else {
        const defaultSession = createSessionMeta('New Session');
        currentSessions = [defaultSession];
        currentSessionId = defaultSession.id;
        setSessions(currentSessions);
        setActiveSessionId(currentSessionId);
      }
    }

    const localId = generateUUID();
    const recordWithMeta = {
      ...record,
      id: record.id || localId,
      localId,
      solvedAt: record.solvedAt || new Date().toISOString(),
      sessionId: currentSessionId,
    };

    const prevForSession = solvesBySessionRef.current?.[currentSessionId] || [];
    const nextLocal = [recordWithMeta, ...prevForSession];
    const nextRefMap = {
      ...(solvesBySessionRef.current || {}),
      [currentSessionId]: nextLocal,
    };
    solvesBySessionRef.current = nextRefMap;
    setSolves(nextLocal);
    setTimeout(() => {
      persistLocal(currentSessions, currentSessionId, solvesBySessionRef.current, {
        changedSessionId: currentSessionId,
      });
    }, 0);

    if (!isSupabaseConfigured || !userId) {
      return recordWithMeta;
    }

    const insertPayload = {
      user_id: userId,
      type: record.type || 'solve',
      raw_time_ms: Number.isFinite(record.time) ? Math.round(record.time) : null,
      final_time_ms: Number.isFinite(record.finalTime) ? Math.round(record.finalTime) : null,
      penalty: record.penalty || null,
      scramble: record.scramble || '',
      solved_at: recordWithMeta.solvedAt,
    };

    if (cloudSessionsEnabled && isValidUUID(currentSessionId) && currentSessionId !== LEGACY_SESSION_ID) {
      insertPayload.session_id = currentSessionId;
    }

    let { data, error } = await supabase
      .from('solves')
      .insert(insertPayload)
      .select()
      .single();

    if (error && insertPayload.session_id) {
      const fallbackPayload = { ...insertPayload };
      delete fallbackPayload.session_id;
      ({ data, error } = await supabase
        .from('solves')
        .insert(fallbackPayload)
        .select()
        .single());
    }

    if (error) {
      console.warn('Unable to save solve to cloud:', error);
      return recordWithMeta;
    }

    const saved = dbRowToRecord(data);
    if (saved) {
      setSolves((prev) => {
        const next = [saved, ...prev.filter((item) => item && item.localId !== localId && item.id !== localId)];
        persistLocal(
          currentSessions,
          currentSessionId,
          {
            ...(solvesBySessionRef.current || {}),
            [currentSessionId]: next,
          },
          { changedSessionId: currentSessionId },
        );
        return next;
      });
      return saved;
    }

    return recordWithMeta;
  }, [activeSessionId, sessions, userId, cloudSessionsEnabled, persistLocal]);

  const deleteSolve = useCallback(async (record) => {
    if (!record) return;

    // 1. Mark identifiers in persistent tombstone blacklist across global and user scopes
    markSolveDeleted(userId, record);

    // 2. Update in-memory solvesBySessionRef and persist only affected session(s)
    const currentSid = activeSessionIdRef.current || activeSessionId;
    const nextRefMap = {};
    const changedSessionIds = [];
    for (const sid of Object.keys(solvesBySessionRef.current || {})) {
      const list = solvesBySessionRef.current[sid] || [];
      const filtered = list.filter((item) => item && !isSameSolve(item, record));
      nextRefMap[sid] = filtered;
      if (filtered.length !== list.length || sid === currentSid) {
        changedSessionIds.push(sid);
      }
    }
    solvesBySessionRef.current = nextRefMap;

    // 3. Update React active session solves state immediately (<1ms)
    setSolves((prev) => prev.filter((item) => item && !isSameSolve(item, record)));

    // 4. Persist updated session(s) to IndexedDB in background (without scanning all sessions/localStorage)
    for (const sid of changedSessionIds) {
      saveSessionSolves(userId, sid, nextRefMap[sid] || []);
    }

    // 5. Soft-delete (with hard-delete fallback) from Supabase cloud
    if (isSupabaseConfigured && userId) {
      try {
        if (record.id && isValidUUID(record.id)) {
          const { error } = await softOrHardDeleteSolves((q) => q.eq('id', record.id));
          if (error) console.warn('Supabase delete by id failed:', error);
        } else {
          const deleteOps = [];
          if (record.scramble) {
            deleteOps.push(
              softOrHardDeleteSolves((q) => q.eq('scramble', record.scramble)).then(({ error }) => {
                if (error) console.warn('Supabase delete by scramble failed:', error);
              }),
            );
          }
          if (record.solvedAt) {
            deleteOps.push(
              softOrHardDeleteSolves((q) => q.eq('solved_at', record.solvedAt)).then(({ error }) => {
                if (error) console.warn('Supabase delete by timestamp failed:', error);
              }),
            );
          }
          if (deleteOps.length) {
            await Promise.all(deleteOps);
          }
        }
      } catch (err) {
        console.warn('Unable to delete solve from cloud:', err);
      }
    }
  }, [activeSessionId, userId, softOrHardDeleteSolves]);

  const updatePenalty = useCallback(async (record, penalty) => {
    let finalTime = record.finalTime;
    if (penalty === 'DNF') {
      finalTime = null;
    } else if (penalty === '+2' && Number.isFinite(record.time)) {
      finalTime = record.time + 2000;
    } else if (!penalty && Number.isFinite(record.time)) {
      finalTime = record.time;
    }

    const updated = { ...record, penalty, finalTime };
    const key = record.id || record.localId;
    const currentSid = activeSessionIdRef.current || activeSessionId;
    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;

    setSolves((prev) => {
      const next = prev.map((item) => ((item.id || item.localId) === key ? updated : item));
      persistLocal(
        curSessions,
        currentSid,
        {
          ...(solvesBySessionRef.current || {}),
          [currentSid]: next,
        },
        { changedSessionId: currentSid },
      );
      return next;
    });

    if (record.id && isSupabaseConfigured && userId) {
      const baseUpdate = {
        penalty,
        final_time_ms: Number.isFinite(finalTime) ? Math.round(finalTime) : null,
      };
      const payload = deltaSupportedRef.current !== false
        ? { ...baseUpdate, updated_at: new Date().toISOString() }
        : baseUpdate;

      let { error } = await supabase
        .from('solves')
        .update(payload)
        .eq('id', record.id)
        .eq('user_id', userId);

      if (error && payload.updated_at && isMissingColumnError(error)) {
        deltaSupportedRef.current = false;
        ({ error } = await supabase
          .from('solves')
          .update(baseUpdate)
          .eq('id', record.id)
          .eq('user_id', userId));
      }

      if (error) {
        console.warn('Unable to update solve:', error);
      }
    }
  }, [activeSessionId, sessions, userId, persistLocal]);

  const clearCurrentSession = useCallback(async () => {
    const currentSid = activeSessionIdRef.current || activeSessionId;
    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;

    solves.forEach((s) => {
      if (s) markSolveDeleted(userId, s);
    });

    setSolves([]);
    const updatedSolvesBySession = {
      ...(solvesBySessionRef.current || {}),
      [currentSid]: [],
    };
    persistLocal(curSessions, currentSid, updatedSolvesBySession, {
      changedSessionId: currentSid,
    });

    // Also clean from guest storage
    const guestLocal = readLocal('guest');
    if (guestLocal?.solvesBySession && guestLocal.solvesBySession[currentSid]) {
      writeLocal('guest', {
        ...guestLocal,
        solvesBySession: {
          ...guestLocal.solvesBySession,
          [currentSid]: [],
        },
      });
    }

    if (isSupabaseConfigured && userId && currentSid) {
      try {
        if (currentSid === LEGACY_SESSION_ID) {
          await softOrHardDeleteSolves((q) => q.is('session_id', null));
        } else {
          await softOrHardDeleteSolves((q) => q.eq('session_id', currentSid));
        }
      } catch (err) {
        console.warn('Unable to clear cloud solves:', err);
      }
    }
  }, [activeSessionId, sessions, solves, userId, persistLocal, softOrHardDeleteSolves]);

  const renameSession = useCallback(async (newName) => {
    if (!newName?.trim()) return;
    const trimmed = newName.trim();
    const currentSid = activeSessionIdRef.current || activeSessionId;

    setSessions((prev) => {
      const next = prev.map((s) => (s.id === currentSid ? { ...s, name: trimmed } : s));
      persistLocal(next, currentSid, solvesBySessionRef.current || {}, {
        changedSessionId: currentSid,
      });
      return next;
    });

    if (isSupabaseConfigured && userId && cloudSessionsEnabled && currentSid && currentSid !== LEGACY_SESSION_ID && isValidUUID(currentSid)) {
      await supabase
        .from('timing_sessions')
        .update({ name: trimmed })
        .eq('id', currentSid)
        .eq('user_id', userId);
    }
  }, [activeSessionId, userId, cloudSessionsEnabled, persistLocal]);

  const deleteSession = useCallback(async (targetSessionId) => {
    const curSessions = sessionsRef.current?.length ? sessionsRef.current : sessions;
    const targetSid = targetSessionId || activeSessionIdRef.current || activeSessionId;
    if (!targetSid) return;

    const currentMap = solvesBySessionRef.current || {};
    const targetSolves = [
      ...(targetSid === (activeSessionIdRef.current || activeSessionId) ? solves : []),
      ...(currentMap[targetSid] || []),
    ];

    // Tombstone all solves in the deleted session to prevent reload resurrection
    targetSolves.forEach((s) => {
      if (s) markSolveDeleted(userId, s);
    });

    const nextSolvesBySession = { ...currentMap };
    delete nextSolvesBySession[targetSid];
    deleteSessionSolves(userId, targetSid);

    let nextSessions = curSessions.filter((s) => s.id !== targetSid);
    let nextActiveId = nextSessions[0]?.id || null;

    // Ensure at least one session always exists
    if (!nextSessions.length) {
      const fallback = createSessionMeta('New Session');
      nextSessions = [fallback];
      nextActiveId = fallback.id;
      nextSolvesBySession[fallback.id] = [];

      if (isSupabaseConfigured && userId && cloudSessionsEnabled) {
        await supabase
          .from('timing_sessions')
          .insert({ id: fallback.id, user_id: userId, name: fallback.name });
      }
    }

    const nextSolves = (nextSolvesBySession[nextActiveId] || []).filter(
      (s) => !isSolveDeleted(userId, s),
    );
    applySessionState(nextSessions, nextActiveId, nextSolves, nextSolvesBySession);

    // Clean guest storage copy if signed in
    if (userId) {
      const guestLocal = readLocal('guest');
      if (guestLocal?.solvesBySession?.[targetSid]) {
        const nextGuestSolves = { ...guestLocal.solvesBySession };
        delete nextGuestSolves[targetSid];
        writeLocal('guest', { ...guestLocal, solvesBySession: nextGuestSolves });
      }
    }

    // Soft-delete (with hard-delete fallback) solves and delete session from Supabase cloud
    if (isSupabaseConfigured && userId) {
      try {
        if (targetSid === LEGACY_SESSION_ID) {
          await softOrHardDeleteSolves((q) => q.is('session_id', null));
        } else {
          await softOrHardDeleteSolves((q) => q.eq('session_id', targetSid));
          if (cloudSessionsEnabled && isValidUUID(targetSid)) {
            await supabase
              .from('timing_sessions')
              .delete()
              .eq('id', targetSid)
              .eq('user_id', userId);
          }
        }
      } catch (err) {
        console.warn('Unable to delete cloud session:', err);
      }
    }
  }, [activeSessionId, sessions, solves, userId, cloudSessionsEnabled, applySessionState, softOrHardDeleteSolves]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId],
  );

  useEffect(() => {
    if (activeSession?.id) {
      lastActiveByEventRef.current[activeSession.event || '3x3'] = activeSession.id;
    }
  }, [activeSession]);

  return {
    sessions,
    activeSession,
    activeSessionId,
    solves,
    loading,
    createSession,
    switchSession,
    switchOrCreateEventSession,
    addSolve,
    deleteSolve,
    updatePenalty,
    clearCurrentSession,
    renameSession,
    deleteSession,
  };
}
