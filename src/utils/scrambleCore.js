/**
 * Shared WCA / csTimer scramble engine core.
 * Powered by `cstimer_module` (published by cs0x7f, author of csTimer).
 *
 * Official WCA / csTimer event codes:
 * - 3x3 / 3x3 OH: '333'     -> Random-state (min2phase), WCA Reg 4b3 >= 2 moves
 * - 2x2:          '222so'   -> Optimal random-state (R U F only), >= 4 moves
 * - 4x4:          '444wca'  -> True WCA random-state 4x4
 * - 5x5:          '555wca'  -> Official WCA 60-move wide-turn scramble
 * - Pyraminx:     'pyrso'   -> Random-state + tips, >= 6 body moves
 * - Skewb:        'skbso'   -> Random-state, >= 7 moves
 * - Megaminx:     'mgmp'    -> Official WCA Pochmann 70-move scramble (7 lines)
 * - Square-1:     'sqrs'    -> Random-state, >= 11 moves
 * - Clock:        'clkwca'  -> Official WCA random-state Clock
 */

import cstimer from 'cstimer_module';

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

const EVENT_CONFIG = {
  '3x3': { type: '333' },
  '333': { type: '333' },
  '3x3_oh': { type: '333' },
  '3oh': { type: '333' },
  '2x2': { type: '222so' },
  '222': { type: '222so' },
  '4x4': { type: '444wca' },
  '444': { type: '444wca' },
  '5x5': { type: '555wca', length: 60 },
  '555': { type: '555wca', length: 60 },
  'pyra': { type: 'pyrso' },
  'pyram': { type: 'pyrso' },
  'pyraminx': { type: 'pyrso' },
  'skewb': { type: 'skbso' },
  'skb': { type: 'skbso' },
  'mega': { type: 'mgmp', length: 70 },
  'minx': { type: 'mgmp', length: 70 },
  'megaminx': { type: 'mgmp', length: 70 },
  'sq1': { type: 'sqrs' },
  'square1': { type: 'sqrs' },
  'square-1': { type: 'sqrs' },
  'clock': { type: 'clkwca' },
};

let seeded = false;

export function ensureCryptoSeed() {
  if (seeded) return;
  seeded = true;
  try {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const buf = new Uint32Array(8);
      cryptoObj.getRandomValues(buf);
      const seedHex = Array.from(buf, (n) => n.toString(16).padStart(8, '0')).join('');
      cstimer.setSeed(seedHex);
      return;
    }
  } catch {
    // Fallback below if Web Crypto is unavailable
  }
  cstimer.setSeed(`${Date.now()}-${Math.random()}`);
}

export function normalizeEventId(eventId = '3x3') {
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
  return EVENT_CONFIG[key] ? key : '3x3';
}

export function formatScrambleString(raw, eventType) {
  if (!raw || typeof raw !== 'string') return '';
  if (eventType === 'mgmp') {
    return raw
      .split('\n')
      .map((line) => line.trim().replace(/\s+/g, ' '))
      .filter(Boolean)
      .join('\n');
  }
  if (eventType === 'sqrs') {
    // Clean csTimer spacing: " (1,3)/ (-2,0) " -> "(1,3) / (-2,0)"
    return raw
      .trim()
      .replace(/\s*\/\s*/g, ' / ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return raw.trim().replace(/\s+/g, ' ');
}

export function generateOfficialScramble(eventId = '3x3', customLength) {
  ensureCryptoSeed();
  const key = String(eventId || '3x3').toLowerCase().trim();
  const config = EVENT_CONFIG[key] || EVENT_CONFIG['3x3'];
  const length = typeof customLength === 'number' && customLength > 0 ? customLength : config.length;
  const raw = length !== undefined
    ? cstimer.getScramble(config.type, length)
    : cstimer.getScramble(config.type);
  return formatScrambleString(raw, config.type);
}
