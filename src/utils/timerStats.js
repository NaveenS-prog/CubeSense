/**
 * Speedcubing Timer Statistics and WCA Regulations Calculation
 */

export function formatTime(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'DNF';
  if (ms < 0) return '0.00';

  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const hundredths = Math.floor((ms % 1000) / 10);

  const secStr = String(seconds).padStart(2, '0');
  const hundStr = String(hundredths).padStart(2, '0');

  if (minutes > 0) {
    return `${minutes}:${secStr}.${hundStr}`;
  }
  return `${seconds}.${hundStr}`;
}

export function formatSolveDisplay(record) {
  if (!record) return '--';
  if (record.penalty === 'DNF') return 'DNF';
  const base = formatTime(record.finalTime ?? record.time);
  return record.penalty === '+2' ? `${base} (+2)` : base;
}

/**
 * Calculates a trimmed WCA Average of N (e.g. Ao5, Ao12, Ao50, Ao100).
 *
 * Official WCA rule (Article 9f):
 * - Trims ceil(N * 0.05) best and ceil(N * 0.05) worst solves (1 for N<=20, 3 for N=50, 5 for N=100).
 * - Up to `trimCount` DNFs are allowed (counted as the worst times and trimmed).
 * - More than `trimCount` DNFs results in a DNF average.
 */
export function calculateTrimmedAverage(solvesChunk) {
  if (!Array.isArray(solvesChunk) || solvesChunk.length < 3) return null;

  const validTimes = [];
  let dnfCount = 0;

  for (const solve of solvesChunk) {
    if (!solve) continue;
    if (solve.penalty === 'DNF' || !Number.isFinite(solve.finalTime)) {
      dnfCount++;
    } else {
      validTimes.push(solve.finalTime);
    }
  }

  const n = validTimes.length + dnfCount;
  if (n < 3) return null;

  const trimCount = Math.ceil(n * 0.05);

  if (dnfCount > trimCount) {
    return 'DNF';
  }

  if (validTimes.length === 0) return 'DNF';

  // Sort valid times ascending
  validTimes.sort((a, b) => a - b);

  const upperTrim = trimCount - dnfCount;
  const trimmed = validTimes.slice(trimCount, validTimes.length - upperTrim);
  if (!trimmed.length) return 'DNF';
  const sum = trimmed.reduce((acc, t) => acc + t, 0);
  return sum / trimmed.length;
}

/**
 * Returns the current average of the last `count` solves (newest first).
 */
export function averageOf(records, count) {
  if (!Array.isArray(records) || records.length < count) return null;
  const chunk = records.slice(0, count);
  return calculateTrimmedAverage(chunk);
}

function lowerBound(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Computes the best WCA trimmed average of size `count` across chronological solves
 * using an incremental sorted sliding window (O(N * K) instead of O(N * K log K)).
 */
function computeBestAverage(chronological, count) {
  if (chronological.length < count || count < 3) return null;

  const trimCount = Math.ceil(count * 0.05);
  const windowSize = count - trimCount * 2;
  if (windowSize <= 0) return null;

  const sorted = [];
  let dnfCount = 0;
  let best = null;

  for (let i = 0; i < chronological.length; i++) {
    const addSolve = chronological[i];
    const addVal = !addSolve || addSolve.penalty === 'DNF' || !Number.isFinite(addSolve.finalTime)
      ? null
      : addSolve.finalTime;

    if (addVal === null) {
      dnfCount++;
    } else {
      sorted.splice(lowerBound(sorted, addVal), 0, addVal);
    }

    if (i >= count) {
      const remSolve = chronological[i - count];
      const remVal = !remSolve || remSolve.penalty === 'DNF' || !Number.isFinite(remSolve.finalTime)
        ? null
        : remSolve.finalTime;
      if (remVal === null) {
        dnfCount--;
      } else {
        const idx = lowerBound(sorted, remVal);
        if (idx < sorted.length && sorted[idx] === remVal) {
          sorted.splice(idx, 1);
        }
      }
    }

    if (i >= count - 1 && dnfCount <= trimCount && sorted.length > 0) {
      const upperTrim = trimCount - dnfCount;
      const end = sorted.length - upperTrim;
      if (end > trimCount) {
        let sum = 0;
        for (let j = trimCount; j < end; j++) {
          sum += sorted[j];
        }
        const avg = sum / (end - trimCount);
        if (best === null || avg < best) {
          best = avg;
        }
      }
    }
  }

  return best;
}

/**
 * Computes comprehensive session statistics including best Ao5, Ao12, Ao50, and Ao100.
 */
export function computeStats(solves) {
  if (!Array.isArray(solves) || solves.length === 0) {
    return {
      pb: null,
      worst: null,
      avg: null,
      ao5: null,
      bestAo5: null,
      ao12: null,
      bestAo12: null,
      ao50: null,
      bestAo50: null,
      ao100: null,
      bestAo100: null,
      totalCount: 0,
      validCount: 0,
      dnfCount: 0,
      plus2Count: 0,
      stdDev: null,
    };
  }

  const valid = solves.filter((s) => s && s.penalty !== 'DNF' && Number.isFinite(s.finalTime));
  const validTimes = valid.map((s) => s.finalTime);

  const pb = validTimes.length ? Math.min(...validTimes) : null;
  const worst = validTimes.length ? Math.max(...validTimes) : null;
  const avg = validTimes.length
    ? validTimes.reduce((sum, t) => sum + t, 0) / validTimes.length
    : null;

  // Standard deviation
  let stdDev = null;
  if (validTimes.length > 1 && avg !== null) {
    const variance =
      validTimes.reduce((sum, t) => sum + Math.pow(t - avg, 2), 0) / validTimes.length;
    stdDev = Math.sqrt(variance);
  }

  // Solves are stored newest-first. Reverse to chronological order to calculate sliding best averages.
  const chronological = [...solves].filter(Boolean).reverse();

  // Find Best Ao5, Ao12, Ao50, Ao100
  const bestAo5 = computeBestAverage(chronological, 5);
  const bestAo12 = computeBestAverage(chronological, 12);
  const bestAo50 = computeBestAverage(chronological, 50);
  const bestAo100 = computeBestAverage(chronological, 100);

  const dnfCount = solves.filter((s) => s && s.penalty === 'DNF').length;
  const plus2Count = solves.filter((s) => s && s.penalty === '+2').length;

  return {
    pb,
    worst,
    avg,
    ao5: averageOf(solves, 5),
    bestAo5,
    ao12: averageOf(solves, 12),
    bestAo12,
    ao50: averageOf(solves, 50),
    bestAo50,
    ao100: averageOf(solves, 100),
    bestAo100,
    totalCount: solves.filter(Boolean).length,
    validCount: valid.length,
    dnfCount,
    plus2Count,
    stdDev,
  };
}
