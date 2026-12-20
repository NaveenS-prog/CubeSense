import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  Copy,
  RefreshCw,
  Volume2,
  VolumeX,
  Eye,
  EyeOff,
  Check,
  Maximize2,
  Minimize2,
  X,
  Settings,
  Cloud,
  Pencil,
  Trash2,
} from 'lucide-react';
import {
  GENERATING_SCRAMBLE_TEXT,
  peekOrTakeScramble,
  requestScramble,
  warmScrambleQueue,
  CUBE_EVENTS,
} from '../utils/scramble';
import { formatTime } from '../utils/timerStats';
import {
  playWarning8s,
  playWarning12s,
  playReadySound,
  playStartSound,
  playStopSound,
  playPbSound,
  isSoundEnabled,
  setSoundEnabled,
} from '../utils/soundEffects';
import { useTimerSessions } from '../hooks/useTimerSessions';
import SolveHistoryPanel from './layout/SolveHistoryPanel';
import CubeNetVisualizer from './CubeNetVisualizer';

const INSPECTION_LIMIT_MS = 15000;
const INSPECTION_DNF_MS = 17000;
const HOLD_TO_START_MS = 100;

// Mirrors csTimer's scrASize formula (scramble.js) so long scrambles (4x4, 5x5, Megaminx) stay compact at the top
function computeScrambleFontSize(text) {
  const len = (text || '').length;
  const rem = Math.max(0.72, Math.min(1.18, Math.pow(55 / Math.max(len, 15), 0.3)));
  return `${rem.toFixed(2)}rem`;
}

const CHROME_PANEL_SELECTOR = '.timer-top-stack, .timer-footer-hints, .timer-visualizer-dock, .solve-panel, .app-sidebar';

// Compositor-only focus mode: toggle .timer-chrome-hidden directly on the chrome panels
// (non-inherited opacity, zero body invalidation, zero layout/paint on 1500+ solve rows)
function setTimerFocusMode(active) {
  if (typeof document === 'undefined') return;
  const shouldHide = Boolean(active);
  const panels = document.querySelectorAll(CHROME_PANEL_SELECTOR);
  for (let i = 0; i < panels.length; i++) {
    panels[i].classList.toggle('timer-chrome-hidden', shouldHide);
  }
}

function timerStatusToClass(status) {
  if (status === 'holding') return 'holding';
  if (status === 'ready') return 'ready';
  if (status === 'running') return 'running';
  if (status === 'inspection') return 'inspection';
  return 'stopped';
}

function SmartTimer({ session, practiceCase, onExitPractice, onOpenAuth }) {
  const {
    sessions,
    activeSession,
    activeSessionId,
    solves,
    createSession,
    switchSession,
    switchOrCreateEventSession,
    addSolve,
    deleteSolve,
    updatePenalty,
    clearCurrentSession,
    renameSession,
    deleteSession,
  } = useTimerSessions(session);

  // Core timer state
  const [timerStatus, setTimerStatus] = useState('idle'); // idle, inspection, holding, ready, running, stopped
  const [displayTime, setDisplayTime] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState('3x3');
  const [scramble, setScramble] = useState(() =>
    practiceCase
      ? practiceCase.setupScramble
      : (peekOrTakeScramble('3x3', true) || GENERATING_SCRAMBLE_TEXT)
  );

  // Inspection states
  const [inspectionRemaining, setInspectionRemaining] = useState(INSPECTION_LIMIT_MS);
  const [inspectionElapsed, setInspectionElapsed] = useState(0);
  const [inspectionPenalty, setInspectionPenalty] = useState(null);

  // Settings & Toggles
  const [useInspection, setUseInspection] = useState(true);
  const [soundActive, setSoundActive] = useState(() => isSoundEnabled());
  const [showVisualizer, setShowVisualizer] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedScramble, setCopiedScramble] = useState(false);
  const [isRenamingSession, setIsRenamingSession] = useState(false);
  const [renameValue, setRenameValue] = useState('');

  // Refs for high-speed performance / animation frame loops
  const timerStatusRef = useRef(timerStatus);
  const inspectionStartRef = useRef(0);
  const solveStartRef = useRef(0);
  const holdTimeoutRef = useRef(null);
  const rafRef = useRef(null);
  const timerDigitsRef = useRef(null);
  const scrambleBlockRef = useRef(null);
  const scrambleTextRef = useRef(null);
  const lastInspectionTextRef = useRef('');
  const scrambleRef = useRef(scramble);
  const activeSolveScrambleRef = useRef(null);
  const scrambleReqRef = useRef(0);
  const inspectionPenaltyRef = useRef(inspectionPenalty);
  const ignoreNextSpaceUpRef = useRef(false);
  const warned8sRef = useRef(false);
  const warned12sRef = useRef(false);
  const lastPbRef = useRef(null);
  const stateSyncTokenRef = useRef(0);

  const selectedEventRef = useRef(selectedEvent);
  useEffect(() => { selectedEventRef.current = selectedEvent; }, [selectedEvent]);

  const addSolveRef = useRef(addSolve);
  useEffect(() => { addSolveRef.current = addSolve; }, [addSolve]);

  const useInspectionRef = useRef(useInspection);
  useEffect(() => { useInspectionRef.current = useInspection; }, [useInspection]);

  const recordSolveRef = useRef();
  const stopSolveRef = useRef();
  const startSolveRef = useRef();
  const startInspectionRef = useRef();
  const beginHoldToStartRef = useRef();
  const abortHoldToStartRef = useRef();
  const hardStopRef = useRef();
  const resetScrambleRef = useRef();

  useEffect(() => { timerStatusRef.current = timerStatus; }, [timerStatus]);
  useEffect(() => { scrambleRef.current = scramble; }, [scramble]);
  useEffect(() => { inspectionPenaltyRef.current = inspectionPenalty; }, [inspectionPenalty]);

  // Track PB cheaply in O(N) instead of running full computeStats (Ao5/Ao12/Ao50/Ao100/StdDev)
  useEffect(() => {
    let best = null;
    for (let i = 0; i < solves.length; i++) {
      const s = solves[i];
      if (s && s.penalty !== 'DNF' && Number.isFinite(s.finalTime)) {
        if (best === null || s.finalTime < best) best = s.finalTime;
      }
    }
    lastPbRef.current = best;
  }, [solves]);

  // Note: cleanup of .timer-chrome-hidden happens on unmount in the keyboard effect below

  const writeScrambleDom = useCallback((text) => {
    scrambleRef.current = text;
    if (scrambleTextRef.current) {
      scrambleTextRef.current.textContent = text;
      scrambleTextRef.current.style.fontSize = computeScrambleFontSize(text);
    }
  }, []);

  const applyNextScramble = useCallback((event = selectedEventRef.current, useCache = false) => {
    const reqId = ++scrambleReqRef.current;
    if (practiceCase) {
      writeScrambleDom(practiceCase.setupScramble);
      setScramble(practiceCase.setupScramble);
      return;
    }

    const ready = peekOrTakeScramble(event, useCache);
    if (ready) {
      writeScrambleDom(ready);
      setScramble(ready);
      return;
    }

    writeScrambleDom(GENERATING_SCRAMBLE_TEXT);
    setScramble(GENERATING_SCRAMBLE_TEXT);
    requestScramble(event)
      .then((next) => {
        if (scrambleReqRef.current === reqId && selectedEventRef.current === event) {
          writeScrambleDom(next);
          setScramble(next);
        }
      })
      .catch((err) => {
        console.warn('Unable to generate scramble:', err);
      });
  }, [practiceCase, writeScrambleDom]);

  // Warm scramble queue on mount & populate initial scramble if cache was empty
  useEffect(() => {
    if (!practiceCase && scrambleRef.current === GENERATING_SCRAMBLE_TEXT) {
      applyNextScramble(selectedEventRef.current, true);
    } else {
      warmScrambleQueue(selectedEventRef.current);
    }
  }, [practiceCase, applyNextScramble]);

  // Practice mode updates
  useEffect(() => {
    if (practiceCase) {
      setScramble(practiceCase.setupScramble);
    }
  }, [practiceCase]);

  const clearHoldTimeout = () => {
    clearTimeout(holdTimeoutRef.current);
    holdTimeoutRef.current = null;
  };

  const stopAnimation = () => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  };

  const writeTimerDigitsDom = (status, text) => {
    if (!timerDigitsRef.current) return;
    if (text !== undefined) {
      timerDigitsRef.current.textContent = text;
    }
    timerDigitsRef.current.className = `timer-display-large timer-digits ${timerStatusToClass(status)}`;
  };

  const setStatus = (status) => {
    timerStatusRef.current = status;
    setTimerStatus(status);
  };

  const setPenalty = (penalty) => {
    inspectionPenaltyRef.current = penalty;
    setInspectionPenalty(penalty);
  };

  const recordSolve = (record) => {
    try {
      const isPb = lastPbRef.current !== null && record.finalTime !== null && record.finalTime < lastPbRef.current;
      addSolveRef.current({
        event: selectedEventRef.current,
        ...record,
        date: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isPb) {
        setTimeout(() => {
          try {
            playPbSound();
          } catch (e) {
            console.warn('PB sound error:', e);
          }
        }, 200);
      }
    } catch (err) {
      console.error('Error recording solve:', err);
    }
  };
  recordSolveRef.current = recordSolve;

  // 1. Start Inspection (or direct hold if inspection disabled)
  const startInspection = () => {
    clearHoldTimeout();
    stopAnimation();

    if (!useInspection) {
      // Direct timer start mode
      setStatus('ready');
      return;
    }

    // Save the scramble being inspected, hide all chrome synchronously (compositor-only opacity),
    // and load the next scramble directly into the hidden DOM so it is already ready on stop.
    stateSyncTokenRef.current++;
    activeSolveScrambleRef.current = scrambleRef.current;
    scrambleBlockRef.current?.classList.add('scramble-block--hidden');
    setTimerFocusMode(true);
    writeTimerDigitsDom('inspection', '15');

    const startedAt = performance.now();
    inspectionStartRef.current = startedAt;
    warned8sRef.current = false;
    warned12sRef.current = false;
    lastInspectionTextRef.current = '15';
    timerStatusRef.current = 'inspection';
    inspectionPenaltyRef.current = null;
    applyNextScramble(selectedEventRef.current, false);

    const token = stateSyncTokenRef.current;
    requestAnimationFrame(() => {
      if (stateSyncTokenRef.current !== token) return;
      setInspectionPenalty(null);
      setInspectionElapsed(0);
      setInspectionRemaining(INSPECTION_LIMIT_MS);
      setDisplayTime(0);
      setTimerStatus('inspection');
    });

    const tickInspection = () => {
      const elapsed = performance.now() - inspectionStartRef.current;
      const remaining = Math.max(0, INSPECTION_LIMIT_MS - elapsed);

      const nextText =
        elapsed >= INSPECTION_DNF_MS
          ? 'DNF'
          : elapsed >= INSPECTION_LIMIT_MS
          ? '+2'
          : `${Math.ceil(remaining / 1000)}`;

      if (timerDigitsRef.current && nextText !== lastInspectionTextRef.current) {
        lastInspectionTextRef.current = nextText;
        timerDigitsRef.current.textContent = nextText;
      }

      // WCA Sound Cues & threshold state updates
      if (elapsed >= 8000 && !warned8sRef.current) {
        warned8sRef.current = true;
        setInspectionElapsed(elapsed);
        playWarning8s();
      }
      if (elapsed >= 12000 && !warned12sRef.current) {
        warned12sRef.current = true;
        setInspectionElapsed(elapsed);
        playWarning12s();
      }
      if (elapsed >= INSPECTION_LIMIT_MS && inspectionPenaltyRef.current !== '+2') {
        setInspectionRemaining(0);
        setPenalty('+2');
      }

      if (elapsed >= INSPECTION_DNF_MS) {
        const solvedScramble = activeSolveScrambleRef.current || scrambleRef.current;
        activeSolveScrambleRef.current = null;
        stopAnimation();
        stateSyncTokenRef.current++;
        writeTimerDigitsDom('stopped', 'DNF');
        scrambleBlockRef.current?.classList.remove('scramble-block--hidden');
        setTimerFocusMode(false);
        setInspectionRemaining(0);
        setPenalty('DNF');
        setStatus('stopped');
        playStopSound();
        const dnfPayload = {
          type: 'solve',
          event: selectedEventRef.current,
          penalty: 'DNF',
          time: null,
          finalTime: null,
          scramble: solvedScramble,
        };
        requestAnimationFrame(() => {
          setTimeout(() => {
            recordSolveRef.current?.(dnfPayload);
          }, 0);
        });
        return;
      }

      rafRef.current = requestAnimationFrame(tickInspection);
    };

    rafRef.current = requestAnimationFrame(tickInspection);
  };
  startInspectionRef.current = startInspection;

  // 2. Begin Hold To Start (Hands down on pads or Space held)
  const beginHoldToStart = () => {
    const status = timerStatusRef.current;
    if (status !== 'inspection' && status !== 'idle' && status !== 'stopped') return;

    if (useInspection && inspectionStartRef.current > 0) {
      const elapsed = performance.now() - inspectionStartRef.current;
      setInspectionElapsed(elapsed);
      setInspectionRemaining(Math.max(0, INSPECTION_LIMIT_MS - elapsed));
    }

    stateSyncTokenRef.current++;
    clearHoldTimeout();
    timerStatusRef.current = 'holding';
    writeTimerDigitsDom('holding');

    holdTimeoutRef.current = setTimeout(() => {
      if (timerStatusRef.current === 'holding') {
        if (useInspection && inspectionStartRef.current > 0) {
          const elapsed = performance.now() - inspectionStartRef.current;
          inspectionPenaltyRef.current = elapsed > INSPECTION_LIMIT_MS ? '+2' : null;
        }
        timerStatusRef.current = 'ready';
        writeTimerDigitsDom('ready');
        playReadySound();
      }
    }, HOLD_TO_START_MS);
  };
  beginHoldToStartRef.current = beginHoldToStart;

  const abortHoldToStart = () => {
    clearHoldTimeout();
    if (timerStatusRef.current === 'holding') {
      const nextStatus = useInspection && inspectionStartRef.current > 0 ? 'inspection' : 'idle';
      timerStatusRef.current = nextStatus;
      writeTimerDigitsDom(nextStatus);
    }
  };
  abortHoldToStartRef.current = abortHoldToStart;

  // 3. Start Solve (Hands lifted or Space released when ready)
  const startSolve = () => {
    if (timerStatusRef.current !== 'ready') return;
    clearHoldTimeout();
    stopAnimation();

    if (useInspection && inspectionStartRef.current > 0) {
      const inspectionTime = performance.now() - inspectionStartRef.current;
      inspectionPenaltyRef.current = inspectionTime > INSPECTION_LIMIT_MS ? '+2' : null;
    }

    // In no-inspection mode, hide all chrome synchronously, capture the scramble, and preload the next one now
    if (!activeSolveScrambleRef.current) {
      activeSolveScrambleRef.current = scrambleRef.current;
      scrambleBlockRef.current?.classList.add('scramble-block--hidden');
      setTimerFocusMode(true);
      applyNextScramble(selectedEventRef.current, false);
    }

    stateSyncTokenRef.current++;
    solveStartRef.current = performance.now();
    timerStatusRef.current = 'running';
    writeTimerDigitsDom('running', '0.00');
    setTimeout(() => {
      try { playStartSound(); } catch { /* ignore */ }
    }, 0);

    const tickSolve = () => {
      const elapsed = performance.now() - solveStartRef.current;
      if (timerDigitsRef.current) {
        timerDigitsRef.current.textContent = formatTime(elapsed);
      }
      rafRef.current = requestAnimationFrame(tickSolve);
    };

    rafRef.current = requestAnimationFrame(tickSolve);
  };
  startSolveRef.current = startSolve;

  // 4. Stop Solve (Hands back on pads or Any key pressed)
  const stopSolve = () => {
    try {
      if (timerStatusRef.current !== 'running') return;
      const endTime = performance.now();
      const rawTime = endTime - solveStartRef.current;
      const finalTime = rawTime + (inspectionPenaltyRef.current === '+2' ? 2000 : 0);

      stopAnimation();
      // Zero React work inside keydown: update digits, color, scramble visibility, and chrome synchronously
      // in DOM (<0.5ms, matching csTimer), then sync React state & persist solve after paint.
      stateSyncTokenRef.current++;
      const token = stateSyncTokenRef.current;
      timerStatusRef.current = 'stopped';
      writeTimerDigitsDom('stopped', formatTime(rawTime));
      scrambleBlockRef.current?.classList.remove('scramble-block--hidden');
      setTimerFocusMode(false);

      const penaltySnapshot = inspectionPenaltyRef.current;
      const solvedScramble = activeSolveScrambleRef.current || scrambleRef.current;
      activeSolveScrambleRef.current = null;

      setTimeout(() => {
        try {
          playStopSound();
        } catch (e) {
          console.warn('Stop sound error:', e);
        }
      }, 0);

      // Flush React state after frame 1 paints; persist solve & update history after frame 2
      const solvePayload = {
        type: 'solve',
        event: selectedEventRef.current,
        penalty: penaltySnapshot,
        time: rawTime,
        finalTime,
        scramble: solvedScramble,
      };
      requestAnimationFrame(() => {
        if (stateSyncTokenRef.current === token && timerStatusRef.current === 'stopped') {
          setInspectionPenalty(penaltySnapshot);
          setDisplayTime(rawTime);
          setTimerStatus('stopped');
        }
        requestAnimationFrame(() => {
          setTimeout(() => {
            recordSolveRef.current?.(solvePayload);
          }, 0);
        });
      });
    } catch (err) {
      console.error('Error in stopSolve:', err);
      setStatus('stopped');
    }
  };
  stopSolveRef.current = stopSolve;

  const resetScramble = () => {
    stateSyncTokenRef.current++;
    activeSolveScrambleRef.current = null;
    clearHoldTimeout();
    stopAnimation();
    writeTimerDigitsDom('idle', '0.00');
    scrambleBlockRef.current?.classList.remove('scramble-block--hidden');
    setTimerFocusMode(false);
    setStatus('idle');
    setDisplayTime(0);
    setInspectionElapsed(0);
    setInspectionRemaining(INSPECTION_LIMIT_MS);
    setPenalty(null);
    applyNextScramble(selectedEventRef.current, false);
  };
  resetScrambleRef.current = resetScramble;

  const hardStop = () => {
    if (timerStatusRef.current === 'idle') return;
    stateSyncTokenRef.current++;
    clearHoldTimeout();
    stopAnimation();
    writeTimerDigitsDom('idle', '0.00');
    if (activeSolveScrambleRef.current) {
      // Cancel any in-flight preload and restore the scramble being inspected
      scrambleReqRef.current++;
      writeScrambleDom(activeSolveScrambleRef.current);
      setScramble(activeSolveScrambleRef.current);
      activeSolveScrambleRef.current = null;
    }
    scrambleBlockRef.current?.classList.remove('scramble-block--hidden');
    setTimerFocusMode(false);
    setDisplayTime(0);
    setInspectionElapsed(0);
    setInspectionRemaining(INSPECTION_LIMIT_MS);
    setPenalty(null);
    setStatus('idle');
  };
  hardStopRef.current = hardStop;

  const copyScramble = async () => {
    try {
      await navigator.clipboard.writeText(scramble);
      setCopiedScramble(true);
      setTimeout(() => setCopiedScramble(false), 1500);
    } catch {
      // clipboard fallback
    }
  };

  const handleEventChange = (e) => {
    const ev = e.target.value;
    const evObj = CUBE_EVENTS.find((item) => item.id === ev);
    activeSolveScrambleRef.current = null;
    switchOrCreateEventSession(ev, evObj?.name || ev);
    selectedEventRef.current = ev;
    setSelectedEvent(ev);
    applyNextScramble(ev, true);
  };

  const toggleSound = () => {
    const next = !soundActive;
    setSoundActive(next);
    setSoundEnabled(next);
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  // Keyboard controls
  useEffect(() => {
    const isTypingTarget = (target) => {
      const tag = target?.tagName?.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
    };

    const handleKeyDown = (e) => {
      if (e.repeat) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('.modal-backdrop')) return;

      if (e.code === 'Escape') {
        if (timerStatusRef.current !== 'idle') {
          e.preventDefault();
          hardStopRef.current?.();
        }
        return;
      }

      if (timerStatusRef.current === 'running') {
        e.preventDefault();
        if (e.code === 'Space') ignoreNextSpaceUpRef.current = true;
        stopSolveRef.current?.();
        return;
      }

      // Re-scramble when pressing 'R' (ignore if holding modifiers like Ctrl+R or Cmd+R)
      if ((e.key === 'r' || e.key === 'R' || e.code === 'KeyR') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (timerStatusRef.current !== 'holding' && timerStatusRef.current !== 'ready') {
          e.preventDefault();
          resetScrambleRef.current?.();
          return;
        }
      }

      if (e.code !== 'Space') return;
      e.preventDefault();

      if (timerStatusRef.current === 'inspection') {
        beginHoldToStartRef.current?.();
      } else if (!useInspectionRef.current && (timerStatusRef.current === 'idle' || timerStatusRef.current === 'stopped')) {
        beginHoldToStartRef.current?.();
      }
    };

    const handleKeyUp = (e) => {
      if (isTypingTarget(e.target) || document.querySelector('.modal-backdrop')) return;
      if (e.code !== 'Space') return;
      e.preventDefault();

      if (ignoreNextSpaceUpRef.current) {
        ignoreNextSpaceUpRef.current = false;
        return;
      }

      if (useInspectionRef.current && (timerStatusRef.current === 'idle' || timerStatusRef.current === 'stopped')) {
        startInspectionRef.current?.();
        return;
      }

      if (timerStatusRef.current === 'holding') {
        abortHoldToStartRef.current?.();
        return;
      }

      if (timerStatusRef.current === 'ready') {
        startSolveRef.current?.();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      clearHoldTimeout();
      stopAnimation();
      setTimerFocusMode(false);
    };
  }, []);

  // Sync selectedEvent & scramble when activeSession changes
  useEffect(() => {
    if (!practiceCase && activeSession?.event && activeSession.event !== selectedEventRef.current) {
      selectedEventRef.current = activeSession.event;
      setSelectedEvent(activeSession.event);
      applyNextScramble(activeSession.event, true);
    }
  }, [activeSession?.id, activeSession?.event, practiceCase, applyNextScramble]);

  const startRenamingSession = () => {
    setRenameValue(activeSession?.name || '');
    setIsRenamingSession(true);
  };

  const commitRenameSession = () => {
    if (renameValue.trim()) {
      renameSession(renameValue.trim());
    }
    setIsRenamingSession(false);
  };

  const cancelRenameSession = () => {
    setIsRenamingSession(false);
  };

  const handleDeleteSession = () => {
    const confirmed = window.confirm(
      `Delete session "${activeSession?.name || 'this session'}" and all ${solves.length} solve(s)? This cannot be undone.`
    );
    if (confirmed) {
      deleteSession(activeSessionId);
    }
  };

  // Display time formatting
  const displayLabel = () => {
    if (timerStatus === 'inspection' || timerStatus === 'holding' || timerStatus === 'ready') {
      if (inspectionPenalty === '+2') return '+2';
      return `${Math.ceil(inspectionRemaining / 1000)}`;
    }
    if (timerStatus === 'stopped' && inspectionPenalty === 'DNF') return 'DNF';
    if (timerStatus === 'idle') return '0.00';
    return formatTime(displayTime);
  };

  const statusClass =
    timerStatus === 'holding'
      ? 'holding'
      : timerStatus === 'ready'
      ? 'ready'
      : timerStatus === 'running'
      ? 'running'
      : timerStatus === 'inspection'
      ? 'inspection'
      : 'stopped';


  const handleLoadScramble = useCallback((scrambleToLoad) => {
    writeScrambleDom(scrambleToLoad);
    setScramble(scrambleToLoad);
  }, [writeScrambleDom]);

  const warningText =
    inspectionElapsed >= 12000
      ? '12 seconds!'
      : inspectionElapsed >= 8000
      ? '8 seconds!'
      : '';

  return (
    <div className={`timer-layout ${isFullscreen ? 'fullscreen-mode' : ''}`}>
      <div className="timer-main">
        {/* Top Stack: Toolbar + Practice Banner + Scramble pinned cleanly to the top (zero overlap) */}
        <div className="timer-top-stack">
          <div className="timer-toolbar">
            <select
              className="toolbar-select"
              value={selectedEvent}
              onChange={handleEventChange}
              disabled={timerStatus === 'running' || practiceCase !== null}
            >
              {CUBE_EVENTS.map((ev) => (
                <option key={ev.id} value={ev.id}>{ev.name}</option>
              ))}
            </select>

            <div className="session-controls">
              {isRenamingSession ? (
                <>
                  <input
                    type="text"
                    className="toolbar-select session-rename-input"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRenameSession();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelRenameSession();
                      }
                    }}
                    aria-label="Session name"
                    autoFocus
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={commitRenameSession}
                    title="Save session name"
                  >
                    <Check className="w-4 h-4 text-emerald-400" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={cancelRenameSession}
                    title="Cancel rename"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <>
                  <select
                    className="toolbar-select session-select"
                    value={activeSessionId || ''}
                    onChange={(e) => switchSession(e.target.value)}
                    disabled={timerStatus === 'running'}
                  >
                    {sessions.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={startRenamingSession}
                    disabled={timerStatus === 'running'}
                    title="Rename session"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={handleDeleteSession}
                    disabled={timerStatus === 'running'}
                    title="Delete session"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => createSession(selectedEvent)}
                disabled={timerStatus === 'running'}
              >
                + Session
              </button>

              {onOpenAuth && (
                <button
                  type="button"
                  className={`toolbar-btn flex items-center gap-1.5 ${
                    session?.user
                      ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
                      : 'text-[var(--text-secondary)] hover:text-white'
                  }`}
                  onClick={onOpenAuth}
                  title={
                    session?.user
                      ? `Cloud Sync Active (${session.user.email})`
                      : 'Sign In to sync solves with Supabase cloud'
                  }
                >
                  <Cloud
                    className={`w-3.5 h-3.5 ${
                      session?.user ? 'text-emerald-400' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  <span className="text-[11px] font-medium hidden xl:inline">
                    {session?.user ? 'Synced' : 'Cloud Sync'}
                  </span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 ml-auto">
              <button
                type="button"
                className={`icon-btn ${soundActive ? 'active' : ''}`}
                onClick={toggleSound}
                title={soundActive ? 'Mute sound effects' : 'Enable sound effects'}
              >
                {soundActive ? <Volume2 className="w-4 h-4 text-white" /> : <VolumeX className="w-4 h-4" />}
              </button>

              <button
                type="button"
                className={`icon-btn ${showVisualizer ? 'active' : ''}`}
                onClick={() => setShowVisualizer((v) => !v)}
                title="Toggle Scramble Visualizer (2D Net / 3D Orbit)"
              >
                {showVisualizer ? <EyeOff className="w-4 h-4 text-white" /> : <Eye className="w-4 h-4" />}
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={toggleFullscreen}
                title="Toggle Fullscreen"
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {practiceCase && (
            <div className="practice-banner">
              <div className="practice-info">
                <span className="practice-tag">Practice Mode</span>
                <span className="font-semibold text-white">{practiceCase.name}</span>
                <span className="text-xs text-[var(--text-secondary)] font-mono">({practiceCase.notation})</span>
              </div>
              {onExitPractice && (
                <button type="button" className="practice-exit-btn" onClick={onExitPractice}>
                  <X className="w-3.5 h-3.5 mr-1" /> Exit
                </button>
              )}
            </div>
          )}

          {/* Scramble Display Block (hidden during inspection/hold/ready/running; preloaded in background for instant reveal on stop) */}
          <div
            ref={scrambleBlockRef}
            className={`scramble-block ${
              timerStatus === 'inspection' ||
              timerStatus === 'holding' ||
              timerStatus === 'ready' ||
              timerStatus === 'running'
                ? 'scramble-block--hidden'
                : ''
            }`}
            aria-hidden={
              timerStatus === 'inspection' ||
              timerStatus === 'holding' ||
              timerStatus === 'ready' ||
              timerStatus === 'running'
            }
          >
            <div
              ref={scrambleTextRef}
              className="scramble scramble-large"
              style={{ fontSize: computeScrambleFontSize(scramble) }}
            >
              {scramble}
            </div>
            <div className="scramble-actions">
              <button
                type="button"
                className="icon-btn"
                onClick={copyScramble}
                title="Copy scramble"
              >
                {copiedScramble ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={resetScramble}
                disabled={timerStatus === 'running'}
                title="New scramble"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>

          </div>
        </div>

        {/* Docked Scramble Visualizer (bottom-right so it never covers centered timer digits) */}
        {showVisualizer && scramble && scramble !== GENERATING_SCRAMBLE_TEXT && (
          <div className="timer-visualizer-dock">
            <CubeNetVisualizer scramble={scramble} event={selectedEvent} size={140} />
          </div>
        )}

        {/* Center Timer Display */}
        <div className="timer-center">
          <div ref={timerDigitsRef} className={`timer-display-large timer-digits ${statusClass}`}>{displayLabel()}</div>
          {warningText && (timerStatus === 'inspection' || timerStatus === 'holding' || timerStatus === 'ready') && (
            <div className="timer-warning text-red-400 font-semibold">{warningText}</div>
          )}
          {inspectionPenalty === '+2' && (
            <div className="timer-warning text-amber-400 font-semibold">+2 inspection penalty applied</div>
          )}
        </div>

        <div className="timer-footer-hints">
          <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={useInspection}
                onChange={(e) => setUseInspection(e.target.checked)}
                className="rounded accent-[var(--accent-blue)]"
              />
              <span>15s WCA Inspection</span>
            </label>
          </div>
        </div>
      </div>

      {/* Right Sidebar: Session History and WCA Analytics */}
      <SolveHistoryPanel
        solves={solves}
        onDelete={deleteSolve}
        onApplyPenalty={updatePenalty}
        onLoadScramble={handleLoadScramble}
        onClearSession={clearCurrentSession}
      />
    </div>
  );
}

export default SmartTimer;
