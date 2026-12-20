/**
 * WCA Official-Compliant & csTimer-Grade Scramble Manager
 * Powered by `cstimer_module` (cs0x7f) running in a dedicated Web Worker
 * with a pre-warmed per-event queue and localStorage first-paint cache.
 */

export const CUBE_EVENTS = [
  { id: '3x3', name: '3x3x3' },
  { id: '2x2', name: '2x2x2' },
  { id: '4x4', name: '4x4x4' },
  { id: '5x5', name: '5x5x5' },
  { id: '3x3_oh', name: '3x3 OH' },
  { id: 'pyra', name: 'Pyraminx' },
  { id: 'skewb', name: 'Skewb' },
  { id: 'mega', name: 'Megaminx' },
  { id: 'sq1', name: 'Square-1' },
  { id: 'clock', name: 'Clock' },
];

export const GENERATING_SCRAMBLE_TEXT = 'Generating scramble...';

function normalizeEventId(eventId = '3x3') {
  const key = String(eventId || '3x3').toLowerCase().trim();
  if (key === '333' || key === '3oh') return '3x3';
  if (key === '222') return '2x2';
  if (key === '444') return '4x4';
  if (key === '555') return '5x5';
  if (key === 'pyram' || key === 'pyraminx') return 'pyra';
  if (key === 'skb') return 'skewb';
  if (key === 'minx' || key === 'megaminx') return 'mega';
  if (key === 'square1' || key === 'square-1') return 'sq1';
  if (key === 'clock') return 'clock';
  if (key === '3x3_oh') return '3x3_oh';
  return CUBE_EVENTS.some((ev) => ev.id === key) ? key : '3x3';
}

async function generateOfficialScrambleLazy(eventId = '3x3', customLength) {
  const mod = await import('./scrambleCore.js');
  return mod.generateOfficialScramble(eventId, customLength);
}

const CACHE_KEY = 'cubesense-scramble-cache-v1';
const QUEUE_TARGET_SIZE = 4;

const scrambleQueues = new Map();
const pendingCount = new Map();
const waiters = new Map(); // eventKey -> Array<{ resolve, reject }>

let workerInstance = null;
let workerDisabled = false;
let reqSeq = 0;
const inFlightRequests = new Map();

function readCache() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeCacheEntry(eventKey, scramble) {
  if (!scramble || scramble === GENERATING_SCRAMBLE_TEXT) return;
  const run = () => {
    try {
      if (typeof localStorage === 'undefined') return;
      const cache = readCache();
      cache[eventKey] = scramble;
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      // Ignore storage quota errors
    }
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 250 });
  } else {
    setTimeout(run, 0);
  }
}

function getQueue(eventKey) {
  let queue = scrambleQueues.get(eventKey);
  if (!queue) {
    queue = [];
    scrambleQueues.set(eventKey, queue);
  }
  return queue;
}

function notifyWaiters(eventKey, scramble) {
  const list = waiters.get(eventKey);
  if (!list || !list.length) return false;
  const { resolve } = list.shift();
  if (!list.length) waiters.delete(eventKey);
  resolve(scramble);
  return true;
}

function getWorker() {
  if (workerDisabled || typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;

  try {
    workerInstance = new Worker(
      new URL('../workers/scrambleWorker.js', import.meta.url),
      { type: 'module' },
    );

    workerInstance.onmessage = (event) => {
      const { id, eventId, scramble, error } = event.data || {};
      const key = inFlightRequests.get(id) || normalizeEventId(eventId);
      inFlightRequests.delete(id);

      const count = Math.max(0, (pendingCount.get(key) || 1) - 1);
      pendingCount.set(key, count);

      if (error || !scramble) {
        console.warn('Scramble worker error:', error);
        const list = waiters.get(key);
        if (list?.length) {
          generateOfficialScrambleLazy(key)
            .then((fallback) => {
              writeCacheEntry(key, fallback);
              notifyWaiters(key, fallback);
            })
            .catch(() => {});
        }
        return;
      }

      // Always keep the latest generated scramble cached for 0ms first paint on reload
      writeCacheEntry(key, scramble);

      // Deliver directly to a waiting caller if one exists; otherwise enqueue
      if (!notifyWaiters(key, scramble)) {
        const q = getQueue(key);
        if (q.length < QUEUE_TARGET_SIZE) {
          q.push(scramble);
        }
      }

      if (getQueue(key).length < QUEUE_TARGET_SIZE) {
        warmScrambleQueue(key);
      }
    };

    workerInstance.onerror = (err) => {
      console.warn('Scramble worker failed, falling back to sync generator:', err);
      workerDisabled = true;
      workerInstance = null;

      // Flush pending waiters via lazy dynamic import so UI never hangs
      for (const [key, list] of waiters.entries()) {
        const pending = list.splice(0, list.length);
        pending.forEach(({ resolve, reject }) => {
          generateOfficialScrambleLazy(key)
            .then((s) => {
              writeCacheEntry(key, s);
              resolve(s);
            })
            .catch(reject);
        });
      }
      waiters.clear();
      pendingCount.clear();
      inFlightRequests.clear();
    };

    return workerInstance;
  } catch (err) {
    console.warn('Unable to create scramble worker, falling back to sync generator:', err);
    workerDisabled = true;
    workerInstance = null;
    return null;
  }
}

export function warmScrambleQueue(eventId = '3x3') {
  const key = normalizeEventId(eventId);
  const queue = getQueue(key);
  const inFlight = pendingCount.get(key) || 0;
  const waiterCount = waiters.get(key)?.length || 0;
  const needed = QUEUE_TARGET_SIZE + waiterCount - queue.length - inFlight;

  if (needed <= 0) return;

  const worker = getWorker();
  if (!worker) return;

  const id = ++reqSeq;
  inFlightRequests.set(id, key);
  pendingCount.set(key, inFlight + 1);
  worker.postMessage({ id, eventId: key });
}

/**
 * Returns a cached/queued official WCA/csTimer scramble immediately if available,
 * or null if the worker needs to generate the first one for this event.
 */
export function peekOrTakeScramble(eventId = '3x3', useCache = false) {
  const key = normalizeEventId(eventId);
  const queue = getQueue(key);
  if (queue.length > 0) {
    const scramble = queue.shift();
    if (queue.length > 0) {
      writeCacheEntry(key, queue[0]);
    }
    warmScrambleQueue(key);
    return scramble;
  }

  if (useCache) {
    const cache = readCache();
    if (cache[key]) {
      const cached = cache[key];
      // Clear consumed cached entry so next reload gets a fresh scramble once warmed
      try {
        delete cache[key];
        localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
      } catch {
        // ignore
      }
      warmScrambleQueue(key);
      return cached;
    }
  }

  warmScrambleQueue(key);
  return null;
}

/**
 * Always resolves to a real official WCA/csTimer scramble (off the main thread via Web Worker).
 */
export function requestScramble(eventId = '3x3') {
  const key = normalizeEventId(eventId);
  const queue = getQueue(key);
  if (queue.length > 0) {
    const scramble = queue.shift();
    warmScrambleQueue(key);
    return Promise.resolve(scramble);
  }

  const worker = getWorker();
  if (!worker) {
    return generateOfficialScrambleLazy(key).then((s) => {
      writeCacheEntry(key, s);
      return s;
    });
  }

  return new Promise((resolve, reject) => {
    const list = waiters.get(key) || [];
    list.push({ resolve, reject });
    waiters.set(key, list);
    warmScrambleQueue(key);
  });
}

// Async compatibility helpers (lazy-load engine if called outside Worker)
export function generate3x3Scramble(length) {
  return requestScramble('3x3', length);
}

export function generate2x2Scramble(length) {
  return requestScramble('2x2', length);
}

export function generate4x4Scramble(length) {
  return requestScramble('4x4', length);
}

export function generate5x5Scramble(length) {
  return requestScramble('5x5', length);
}

export function generatePyraminxScramble(length) {
  return requestScramble('pyra', length);
}

export function generateSkewbScramble(length) {
  return requestScramble('skewb', length);
}

export function generateMegaminxScramble() {
  return requestScramble('mega');
}

export function generateSquare1Scramble() {
  return requestScramble('sq1');
}

export function generateClockScramble() {
  return requestScramble('clock');
}

export function generateScramble(eventOrLength = '3x3', customLength) {
  if (typeof eventOrLength === 'number') {
    return generateOfficialScrambleLazy('3x3', eventOrLength);
  }
  return generateOfficialScrambleLazy(eventOrLength, customLength);
}

/**
 * Synchronous queue pop (returns null if worker hasn't finished yet).
 */
export function getQueuedScramble(eventId = '3x3') {
  return peekOrTakeScramble(eventId, true);
}

// Start warming the default 3x3 Web Worker queue immediately at module load,
// then gently pre-warm 2x2 and 4x4 in idle time (matching csTimer's background cache strategy).
if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
  setTimeout(() => {
    warmScrambleQueue('3x3');
    setTimeout(() => warmScrambleQueue('2x2'), 1500);
    setTimeout(() => warmScrambleQueue('4x4'), 3000);
  }, 0);
}

export default {
  CUBE_EVENTS,
  GENERATING_SCRAMBLE_TEXT,
  generateScramble,
  getQueuedScramble,
  peekOrTakeScramble,
  requestScramble,
  warmScrambleQueue,
  generate3x3Scramble,
  generate2x2Scramble,
  generate4x4Scramble,
  generate5x5Scramble,
  generatePyraminxScramble,
  generateSkewbScramble,
  generateMegaminxScramble,
  generateSquare1Scramble,
  generateClockScramble,
};
