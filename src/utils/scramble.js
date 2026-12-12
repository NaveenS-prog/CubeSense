/**
 * WCA Official-Compliant Scramble Generator
 * Powered by JSSS (JavaScript Scramble Suite) via scrambow.
 * 
 * Events supported:
 * - 3x3x3 / 3x3 OH: Official WCA Random State (Kociemba Two-Phase Algorithm, ~21 moves)
 * - 2x2x2: Official WCA Random State (Optimal God's Algorithm, R U F only, 9-11 moves)
 * - 4x4x4: Official WCA scramble (40-44 moves, outer + wide turns Rw, Uw, Fw)
 * - 5x5x5: Official WCA scramble (60 moves, outer + wide turns Rw, Lw, Uw, Dw, Fw, Bw)
 * - Pyraminx: Official WCA Random State (8-11 body moves + 0-4 random tips)
 * - Skewb: Official WCA Random State (11 moves)
 * - Megaminx: Official WCA Pochmann notation (70 moves in 7 lines)
 * - Square-1: Official WCA Random State notation
 * - Clock: Official WCA pins and dials notation
 */

import * as scrambowPkg from 'scrambow';

const ScrambowClass =
  scrambowPkg.Scrambow ||
  scrambowPkg.default?.Scrambow ||
  scrambowPkg.default;

let scramblerInstance = null;

function getScrambler() {
  if (!scramblerInstance && typeof ScrambowClass === 'function') {
    try {
      scramblerInstance = new ScrambowClass();
    } catch (e) {
      console.warn('Scrambow init failed, falling back to local generator:', e);
      scramblerInstance = null;
    }
  }
  return scramblerInstance;
}

// Fallback move tables and axes in case of external bundle failure
const MOVES_3X3 = ['R', 'L', 'U', 'D', 'F', 'B'];
const MODIFIERS = ['', "'", '2'];
const AXIS_3X3 = { R: 0, L: 0, U: 1, D: 1, F: 2, B: 2 };

function generateFallback3x3(length = 21) {
  const scramble = [];
  let lastAxis = -1;
  let secondLastAxis = -1;

  for (let i = 0; i < length; i++) {
    let face;
    let axis;
    do {
      face = MOVES_3X3[Math.floor(Math.random() * MOVES_3X3.length)];
      axis = AXIS_3X3[face];

      // No same face or cancelling moves on same axis
      if (axis === lastAxis) {
        if (scramble.length > 0 && scramble[scramble.length - 1][0] === face) continue;
        if (axis === secondLastAxis) continue;
      }
      break;
    } while (true);

    const mod = MODIFIERS[Math.floor(Math.random() * MODIFIERS.length)];
    scramble.push(face + mod);
    secondLastAxis = lastAxis;
    lastAxis = axis;
  }
  return scramble.join(' ');
}

export function generate3x3Scramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('333').setLength(length) : sb.setType('333');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow 3x3 error:', e);
    }
  }
  return generateFallback3x3(length || 21);
}

export function generate2x2Scramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('222').setLength(length) : sb.setType('222');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow 2x2 error:', e);
    }
  }
  // Fallback 2x2: R, U, F perpendicular turns
  const moves = ['R', 'U', 'F'];
  const scramble = [];
  let last = '';
  for (let i = 0; i < (length || 10); i++) {
    let f;
    do {
      f = moves[Math.floor(Math.random() * moves.length)];
    } while (f === last);
    scramble.push(f + MODIFIERS[Math.floor(Math.random() * MODIFIERS.length)]);
    last = f;
  }
  return scramble.join(' ');
}

export function generate4x4Scramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('444').setLength(length) : sb.setType('444');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow 4x4 error:', e);
    }
  }
  return generateFallback3x3(42);
}

export function generate5x5Scramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('555').setLength(length) : sb.setType('555');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow 5x5 error:', e);
    }
  }
  return generateFallback3x3(60);
}

export function generatePyraminxScramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('pyram').setLength(length) : sb.setType('pyram');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow Pyraminx error:', e);
    }
  }
  return 'U L R B u l r b';
}

export function generateSkewbScramble(length) {
  const sb = getScrambler();
  if (sb) {
    try {
      const gen = length ? sb.setType('skewb').setLength(length) : sb.setType('skewb');
      const res = gen.get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim().replace(/\s+/g, ' ');
      }
    } catch (e) {
      console.warn('Scrambow Skewb error:', e);
    }
  }
  return 'R L U B R L U B R L U';
}

export function generateMegaminxScramble() {
  const sb = getScrambler();
  if (sb) {
    try {
      const res = sb.setType('minx').get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim();
      }
    } catch (e) {
      console.warn('Scrambow Megaminx error:', e);
    }
  }
  // Pochmann fallback
  const lines = [];
  for (let l = 0; l < 7; l++) {
    const moves = [];
    for (let p = 0; p < 5; p++) {
      moves.push(Math.random() < 0.5 ? 'R++' : 'R--', Math.random() < 0.5 ? 'D++' : 'D--');
    }
    moves.push(Math.random() < 0.5 ? 'U' : "U'");
    lines.push(moves.join(' '));
  }
  return lines.join('\n');
}

export function generateSquare1Scramble() {
  const sb = getScrambler();
  if (sb) {
    try {
      const res = sb.setType('sq1').get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim();
      }
    } catch (e) {
      console.warn('Scrambow Square-1 error:', e);
    }
  }
  return '(1, 0) / (0, -3) / (-1, 0) /';
}

export function generateClockScramble() {
  const sb = getScrambler();
  if (sb) {
    try {
      const res = sb.setType('clock').get(1);
      if (res?.[0]?.scramble_string) {
        return res[0].scramble_string.trim();
      }
    } catch (e) {
      console.warn('Scrambow Clock error:', e);
    }
  }
  return 'UR0+ DR0+ DL0+ UL0+';
}

export function generateScramble(eventOrLength = '3x3', customLength) {
  if (typeof eventOrLength === 'number') {
    return generate3x3Scramble(eventOrLength);
  }

  const ev = String(eventOrLength).toLowerCase().trim();

  switch (ev) {
    case '2x2':
    case '222':
      return generate2x2Scramble(customLength);
    case '4x4':
    case '444':
      return generate4x4Scramble(customLength);
    case '5x5':
    case '555':
      return generate5x5Scramble(customLength);
    case 'pyra':
    case 'pyram':
    case 'pyraminx':
      return generatePyraminxScramble(customLength);
    case 'skewb':
    case 'skb':
      return generateSkewbScramble(customLength);
    case 'mega':
    case 'minx':
    case 'megaminx':
      return generateMegaminxScramble();
    case 'sq1':
    case 'square1':
    case 'square-1':
      return generateSquare1Scramble();
    case 'clock':
      return generateClockScramble();
    case '3x3_oh':
    case '3oh':
    case '333':
    case '3x3':
    default:
      return generate3x3Scramble(customLength);
  }
}

const QUEUE_TARGET_SIZE = 2;
const scrambleQueues = new Map();
const pendingRefills = new Set();

function normalizeQueueEvent(eventId = '3x3') {
  return String(eventId || '3x3').toLowerCase().trim();
}

function scheduleIdle(fn) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(fn, { timeout: 250 });
  } else {
    setTimeout(fn, 0);
  }
}

export function warmScrambleQueue(eventId = '3x3') {
  const key = normalizeQueueEvent(eventId);
  let queue = scrambleQueues.get(key);
  if (!queue) {
    queue = [];
    scrambleQueues.set(key, queue);
  }
  if (queue.length >= QUEUE_TARGET_SIZE || pendingRefills.has(key)) {
    return;
  }

  pendingRefills.add(key);
  scheduleIdle(() => {
    pendingRefills.delete(key);
    let q = scrambleQueues.get(key);
    if (!q) {
      q = [];
      scrambleQueues.set(key, q);
    }
    if (q.length < QUEUE_TARGET_SIZE) {
      q.push(generateScramble(key));
      if (q.length < QUEUE_TARGET_SIZE) {
        warmScrambleQueue(key);
      }
    }
  });
}

export function getQueuedScramble(eventId = '3x3') {
  const key = normalizeQueueEvent(eventId);
  const queue = scrambleQueues.get(key);
  const scramble = queue && queue.length > 0 ? queue.shift() : generateScramble(key);
  warmScrambleQueue(key);
  return scramble;
}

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

export default {
  generateScramble,
  getQueuedScramble,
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
  CUBE_EVENTS,
};
