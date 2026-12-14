# Design: Event-Linked Sessions, Ao50/Ao100 Stats, and Touchpad Removal

## Intent & Why
Currently, switching the WCA event dropdown in CubeSense changes the scramble without changing the active session, which mixes `2x2`, `3x3`, `4x4`, etc. times into the same PB and averages. Additionally, `stdDev` is already computed in `timerStats.js` but not shown in the stats panel, `Ao50`/`Ao100` are missing, and the On-Screen Touchpads add UI clutter.

## Goals
1. **Event-Linked Sessions**: Associate every session with a WCA event (`'3x3'`, `'2x2'`, `'4x4'`, etc.). Changing the event dropdown automatically switches to a session belonging to that event (creating one if none exists), and switching sessions updates the active event and scramble.
2. **Extended Rolling Averages & Consistency**: Add `ao50`, `bestAo50`, `ao100`, and `bestAo100` to `computeStats()` and display `Ao50`, `Ao100`, and `StdDev` in `SolveHistoryPanel`.
3. **Remove On-Screen Touchpads**: Remove all touchpad state, settings toggle, JSX, and CSS.

## Non-Goals (Deferred)
- CFOP phase splits (Cross, F2L, OLL, PLL) and time-distribution histograms are deferred to a later iteration.
- Retroactive per-solve event migration for historical solves without an `event` column (existing sessions default to `'3x3'`).

## Anti-Goals
- Do not break existing Supabase sync if the user hasn't run the new `timing_sessions.event` SQL migration yet.
- Do not mix solves from different events when computing session stats.

## Approaches Considered
- **Approach A (Chosen): Store `event` in IndexedDB + Optional `timing_sessions.event` Column in Supabase**
  - Each session carries `event` (default `'3x3'`), persisted in IndexedDB and synced to `timing_sessions.event` in Supabase with automatic fallback when the column does not exist yet.
  - Chosen for cross-device consistency without blocking immediate usage.
- **Approach B (Rejected): Client-Only `event` Mapping in IndexedDB**
  - Avoids a 1-line SQL migration, but loses session-to-event bindings across devices.

## Architecture & Behavior

### 1. Event-Linked Sessions (`supabase-schema.sql`, `useTimerSessions.js`, `SmartTimer.jsx`)
- **Schema (`supabase-schema.sql`)**:
  - Idempotent migration: `alter table public.timing_sessions add column if not exists event text not null default '3x3';`
- **Session Metadata (`useTimerSessions.js`)**:
  - `createSessionMeta(name, event = '3x3')` stores `event` on each session.
  - `load()` selects `id, name, created_at, event` from `timing_sessions`, falling back to `id, name, created_at` (with local IndexedDB `event` preserved, defaulting to `'3x3'`) if the column is missing.
  - `createSession(event = '3x3', customName)` creates a session tagged with `event` and inserts `event` into `timing_sessions` (falling back without `event` on column-missing error).
  - `switchOrCreateEventSession(event)` finds an existing session with `s.event === event` (preferring the most recently used session for that event if multiple exist, or the first matching session) and switches to it via `switchSession(match.id)`; if none exists, creates a new session named after the event label (e.g., `"2x2"`, `"4x4"`, `"3x3 OH"`).
  - `+ Session` button in `SmartTimer.jsx` passes `selectedEvent` to `createSession(selectedEvent)`.
- **Toolbar Sync (`SmartTimer.jsx`)**:
  - Changing the event `<select>` calls `switchOrCreateEventSession(ev)`, sets `selectedEvent` to `ev`, and loads a queued scramble for `ev`.
  - Selecting a different session in the session `<select>` calls `switchSession(sid)`, and an effect watching `activeSession?.event` updates `selectedEvent` and generates a matching scramble when the session's event differs from `selectedEvent` (skipping while `practiceCase` is active).

### 2. Ao50, Ao100, and StdDev (`timerStats.js`, `SolveHistoryPanel.jsx`)
- **`computeStats(solves)` (`timerStats.js`)**:
  - Uses existing `calculateTrimmedAverage` (WCA 5% trim: trims best 3 and worst 3 for Ao50, best 5 and worst 5 for Ao100 — `Math.ceil(len * 0.05)` already computes `3` for 50 and `5` for 100!).
  - Adds `ao50`, `bestAo50`, `ao100`, `bestAo100` to the returned stats object.
- **Display (`SolveHistoryPanel.jsx`)**:
  - Keep the 2-column `.stats-grid` clean and compact: `Best (PB)`, `Session Mean`, `Current Ao5`, `Current Ao12`, `Current Ao50`, `Current Ao100`, plus `StdDev` (consistency).

### 3. Remove On-Screen Touchpads (`SmartTimer.jsx`, `index.css`)
- Remove `showTouchpads`, `touchLeftDown`, `touchRightDown`, `touchpadsDownRef`, the touchpad `useEffect`, the `.onscreen-touchpads` JSX, and the `On-Screen Touchpads` toggle in `SmartTimer.jsx`.
- Remove `.onscreen-touchpads` and `.touchpad-zone*` rules from `src/index.css`.

## Builder Calls Made
- **Multiple sessions for the same event**: Track `lastActiveByEvent` in memory (or pick the first matching session) when switching via the event dropdown.
- **Session naming when auto-created by event switch**: Use the event's short display name (e.g., `"2x2"`, `"4x4"`, `"Pyraminx"`) for the first auto-created session of that event, and `Session N` (or `${event} ${n}`) when clicking `+ Session`.
- **WCA trim rule for Ao50/Ao100**: Reuse `calculateTrimmedAverage` (`Math.ceil(50 * 0.05) = 3` and `Math.ceil(100 * 0.05) = 5`, matching official WCA 5% trim).
