# Event-Linked Sessions, Ao50/Ao100 Stats & Touchpad Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bind every CubeSense session to a WCA event (auto-switching/creating sessions on event change), add `Ao50`, `Ao100`, and `StdDev` to the stats panel, and remove the On-Screen Touchpads feature.

**Architecture:** Extend `timing_sessions` and local IndexedDB session metadata with an `event` field (`'3x3'` default) with automatic fallback when the Supabase `event` column is not yet present; add `ao50`, `bestAo50`, `ao100`, `bestAo100` in `timerStats.js` and render them with `stdDev` in `SolveHistoryPanel.jsx`; strip all touchpad state, JSX, and CSS from `SmartTimer.jsx` and `index.css`.

**Tech Stack:** React 18, Vite 4, IndexedDB (`src/lib/solveDb.js`), Supabase JS v2, `lucide-react`.

**Spec:** `docs/superpowers/specs/2026-12-14-event-sessions-design.md`

## Global Constraints
- Existing sessions without an `event` field default to `'3x3'`.
- Supabase `timing_sessions.event` queries and inserts must fall back cleanly if the column does not exist yet in the live database.
- Changing the event dropdown must auto-switch to a session belonging to that event (or create one named after the event if none exists), and switching sessions must sync `selectedEvent` and regenerate a matching scramble (except during `practiceCase`).
- `Ao50` and `Ao100` must use the WCA 5% trim (`calculateTrimmedAverage`: trims best/worst 3 for 50 solves, best/worst 5 for 100 solves).
- All On-Screen Touchpads state, controls, JSX, and CSS must be completely removed.

## Review Focus
- `LEGACY_SESSION_ID` or pre-migration Supabase rows lacking `timing_sessions.event` must not fail `load()` or `createSession(event)` (`42703` missing-column fallback).
- Switching to an event with multiple sessions (e.g. two `3x3` sessions) should pick the most recently active session for that event rather than creating a duplicate.
- Switching sessions while `practiceCase` is active must not overwrite `practiceCase.setupScramble`.
- `Ao50` / `Ao100` with `< 50` / `< 100` solves must return `null` (`'--'`), and with `>= 50` / `>= 100` solves containing DNFs (>3 DNFs in 50 or >5 DNFs in 100) must return `'DNF'`.
- Removing touchpad state/refs must leave zero dangling references in `resetScramble`, keyboard handlers, or settings UI.

---

### Task 1: Add `Ao50` & `Ao100` to `timerStats.js` and Display Them (+ `StdDev`) in `SolveHistoryPanel.jsx`

**Files:**
- Modify: `src/utils/timerStats.js:88-174`
- Modify: `src/components/layout/SolveHistoryPanel.jsx:158-165`

**Interfaces:**
- Produces: `computeStats(solves)` returning `{ pb, worst, avg, ao5, bestAo5, ao12, bestAo12, ao50, bestAo50, ao100, bestAo100, totalCount, validCount, dnfCount, plus2Count, stdDev }`.

- [ ] **Step 1: Write failing verification test for `ao50`, `bestAo50`, `ao100`, `bestAo100`**

Create a temporary Node verification check running against `src/utils/timerStats.js`:
```js
import assert from 'node:assert/strict';
import { computeStats } from './src/utils/timerStats.js';

const empty = computeStats([]);
assert.equal(empty.ao50, null);
assert.equal(empty.bestAo50, null);
assert.equal(empty.ao100, null);
assert.equal(empty.bestAo100, null);

// 105 solves newest-first: solves 0..99 are 10000ms, solves 100..104 are 5000ms
const solves105 = Array.from({ length: 105 }, (_, i) => ({
  time: i < 100 ? 10000 : 5000,
  finalTime: i < 100 ? 10000 : 5000,
  penalty: null,
}));
const stats105 = computeStats(solves105);
assert.equal(stats105.ao50, 10000);
assert.equal(stats105.ao100, 10000);
assert.ok(stats105.bestAo50 < 10000, 'bestAo50 should include older 5000ms solves');
assert.ok(stats105.bestAo100 < 10000, 'bestAo100 should include older 5000ms solves');

// >5 DNFs in 100 solves -> ao100 === 'DNF'
const dnf100 = Array.from({ length: 100 }, (_, i) => ({
  time: 10000,
  finalTime: i < 6 ? null : 10000,
  penalty: i < 6 ? 'DNF' : null,
}));
assert.equal(computeStats(dnf100).ao100, 'DNF');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/naveen/Projects/CubeSense && node --input-type=module -e "..."`
Expected: FAIL (`empty.ao50` is `undefined`, not `null`).

- [ ] **Step 3: Implement `bestAo50`, `ao50`, `bestAo100`, `ao100` in `src/utils/timerStats.js`**

Add a shared helper `computeBestAverage(chronological, count)` using `calculateTrimmedAverage`, use it for `bestAo5`, `bestAo12`, `bestAo50`, `bestAo100`, and add `ao50: averageOf(solves, 50)`, `bestAo50`, `ao100: averageOf(solves, 100)`, `bestAo100` to both the empty return object and main return object of `computeStats(solves)`.

- [ ] **Step 4: Update `.stats-grid` in `src/components/layout/SolveHistoryPanel.jsx`**

Add `<StatCell label="Current Ao50" ... />`, `<StatCell label="Current Ao100" ... />`, and `<StatCell label="Consistency (σ)" value={formatStat(stats.stdDev)} />` inside `.stats-grid`.

- [ ] **Step 5: Run test and `npm run build` to verify pass**

Run: `cd /home/naveen/Projects/CubeSense && node --input-type=module -e "..." && npm run build`
Expected: PASS and `vite build` exits `0`.

- [ ] **Step 6: Commit**

```bash
git add src/utils/timerStats.js src/components/layout/SolveHistoryPanel.jsx
git commit -m "feat(stats): add Ao50, Ao100, and StdDev display to session stats"
```

---

### Task 2: Add `event` Field to `supabase-schema.sql` and `useTimerSessions.js`

**Files:**
- Modify: `supabase-schema.sql:99-104`
- Modify: `src/hooks/useTimerSessions.js:21-31, 324-390, 560-775, 1180-1282`

**Interfaces:**
- Consumes: `CUBE_EVENTS` (or event string IDs like `'3x3'`, `'2x2'`, etc.).
- Produces:
  - `sessions`: Array of `{ id, name, event, createdAt }`.
  - `createSession(event = '3x3', customName)`: creates and activates a new session for `event`.
  - `switchOrCreateEventSession(event, fallbackLabel)`: switches to the most recently used (or first) session with `s.event === event`, or calls `createSession(event, fallbackLabel || event)`.

- [ ] **Step 1: Write failing verification test for event-linked sessions & missing-column fallback**

Bundle `src/hooks/useTimerSessions.js` in a Node test script with mocked React, `solveDb`, and Supabase (simulating both `event` column present and `42703` column-missing error) and assert:
1. Initial default session has `event: '3x3'`.
2. `switchOrCreateEventSession('2x2', '2x2x2')` creates a new session `{ name: '2x2x2', event: '2x2' }` when none exists and switches `activeSessionId` to it.
3. Calling `switchOrCreateEventSession('3x3', '3x3x3')` switches back to the most recently active `'3x3'` session without creating a duplicate.
4. When Supabase returns `42703` (`column timing_sessions.event does not exist`), `load()` and `createSession('4x4')` succeed without throwing and preserve `event: '4x4'` locally.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/naveen/Projects/CubeSense && node verify_event_sessions.mjs`
Expected: FAIL (`switchOrCreateEventSession` is not a function).

- [ ] **Step 3: Update `supabase-schema.sql` and `src/hooks/useTimerSessions.js`**

- In `supabase-schema.sql`, append:
  `alter table public.timing_sessions add column if not exists event text not null default '3x3';`
- In `src/hooks/useTimerSessions.js`:
  - Update `createSessionMeta(name, event = '3x3')` to include `event: event || '3x3'`.
  - Track `sessionEventSupportedRef = useRef(true)` and `lastActiveByEventRef = useRef({})` (updated whenever `activeSession` changes).
  - In `load()`, select `id, name, created_at, event` from `timing_sessions` with `42703` fallback to `id, name, created_at` (preserving local `event` from `localState.sessions` or defaulting to `'3x3'`).
  - Update `createSession(event = '3x3', customName)` to store `event`, pass `event` to `timing_sessions.insert(...)` with fallback without `event` on `42703`.
  - Add `switchOrCreateEventSession(event = '3x3', defaultName)` that checks `lastActiveByEventRef.current[event]` (verifying it still exists in `sessionsRef.current`) then `sessionsRef.current.find((s) => (s.event || '3x3') === event)`, switching via `switchSession(match.id)` or creating via `createSession(event, defaultName || event)`.
  - Export `switchOrCreateEventSession` from `useTimerSessions`.

- [ ] **Step 4: Run test and `npm run build` to verify pass**

Run: `cd /home/naveen/Projects/CubeSense && node verify_event_sessions.mjs && npm run build`
Expected: PASS and `vite build` exits `0`.

- [ ] **Step 5: Commit**

```bash
git add supabase-schema.sql src/hooks/useTimerSessions.js
git commit -m "feat(sessions): bind sessions to WCA events with auto-switch/create and DB fallback"
```

---

### Task 3: Wire Event-Session Sync & Remove Touchpads in `SmartTimer.jsx` and `index.css`

**Files:**
- Modify: `src/components/SmartTimer.jsx:40-95, 130-190, 385-415, 510-540, 595-685, 795-845`
- Modify: `src/index.css:445-486`

**Interfaces:**
- Consumes: `activeSession`, `createSession`, `switchSession`, `switchOrCreateEventSession` from `useTimerSessions`.

- [ ] **Step 1: Update `SmartTimer.jsx` for event-linked session switching**

- Destructure `switchOrCreateEventSession` from `useTimerSessions(session)`.
- In `handleEventChange(e)`:
  - Find `evObj = CUBE_EVENTS.find((item) => item.id === ev)`.
  - Call `switchOrCreateEventSession(ev, evObj?.name || ev)`.
  - Update `selectedEvent` and `setScramble(getQueuedScramble(ev))`.
- Add a `useEffect` watching `activeSession?.id, activeSession?.event, practiceCase`:
  - If `!practiceCase && activeSession?.event && activeSession.event !== selectedEventRef.current`, update `setSelectedEvent(activeSession.event)` and `setScramble(getQueuedScramble(activeSession.event))`.
- Update `+ Session` button `onClick={() => createSession(selectedEvent)}`.

- [ ] **Step 2: Remove On-Screen Touchpads from `SmartTimer.jsx` and `src/index.css`**

- In `SmartTimer.jsx`: remove `showTouchpads`, `touchLeftDown`, `touchRightDown`, `touchpadsDownRef`, the touchpad `useEffect`, `touchpadsDownRef.current = false` in `resetScramble`, the `.onscreen-touchpads` JSX block, and the `On-Screen Touchpads` checkbox from settings.
- In `src/index.css`: remove the `/* On-Screen Touchpads */` CSS block (`.onscreen-touchpads`, `.touchpad-zone`, `.touchpad-zone:hover`, `.touchpad-zone:active`, `.touchpad-zone.active`).

- [ ] **Step 3: Verify no dangling touchpad references and build passes**

Run: `cd /home/naveen/Projects/CubeSense && ! grep -rn "touchpad\|showTouchpads\|touchLeftDown" src/ && npm run build`
Expected: `grep` returns no matches and `vite build` exits `0`.

- [ ] **Step 4: Commit**

```bash
git add src/components/SmartTimer.jsx src/index.css
git commit -m "feat(timer): sync event selector with event sessions and remove touchpads"
```
