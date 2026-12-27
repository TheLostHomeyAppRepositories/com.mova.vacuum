'use strict';

const {
  CHARGING_STATE,
  DreameState,
  MovaState,
  MovaStatus,
} = require('./constants');

/**
 * Cleaning tasks that start a job session (siid 4, piid 7).
 * 1 auto, 2 zone, 3 segment/room, 4 spot.
 */
const CLEANING_TASK_ACTIVE = new Set([1, 2, 3, 4]);

/**
 * Paused variants of those cleaning tasks, including wash-paused 31–33.
 * Docking-paused 11/16–18 keep an already open session alive because task
 * status is not 0, but they do not start a session on their own.
 */
const CLEANING_TASK_PAUSED = new Set([
  6, 7, 8, 9, 10,
  12, 13, 14, 15,
  31, 32, 33,
]);

const AT_DOCK_CHARGING_STATES = new Set([
  CHARGING_STATE.Charging,
  CHARGING_STATE.Completed,
  CHARGING_STATE.Charging2,
]);

const AT_DOCK_STATUSES = new Set([
  MovaStatus.Charging,
  MovaStatus.ChargingComplete,
  MovaStatus.Drying,
  MovaStatus.Washing,
  MovaStatus.SelfWashing,
  MovaStatus.SelfDrying,
  MovaStatus.AutoEmptying,
  MovaStatus.FillingWater,
  MovaStatus.CleanSummarizing,
  MovaStatus.StationReset,
  MovaStatus.WaterDraining,
  MovaStatus.DryingStart,
  MovaStatus.BackWashing,
]);

const IDLE_LIKE_STATUSES = new Set([
  MovaStatus.Idle,
  MovaStatus.Sleeping,
  MovaStatus.Standby,
]);

/**
 * How long a vacuum-then-mop job may sit at the dock with task 0 while the
 * station empties and prepares the mop. The reported Z60 gap was about
 * 3.5 minutes; 10 minutes covers a slow empty or wash without holding forever.
 * Vacuum-only and mop-only jobs never start this hold.
 */
const MOP_PASS_HOLD_MS = 10 * 60 * 1000;

const GENERIC_CLEANING_STATUSES = new Set([
  MovaStatus.Cleaning,
  MovaStatus.PartCleaning,
  MovaStatus.FollowWall,
  MovaStatus.SegmentCleaning,
  MovaStatus.ZoneCleaning,
  MovaStatus.SpotCleaning,
  MovaStatus.SummonClean,
  MovaStatus.Shortcut,
]);

const AT_DOCK_MOVA_STATES = new Set([
  MovaState.Charging,
  MovaState.Drying,
  MovaState.Washing,
]);

const IDLE_LIKE_MOVA_STATES = new Set([
  MovaState.Idle,
  MovaState.Dormant,
  MovaState.Sleeping,
  MovaState.WaitingForTask,
]);

const AT_DOCK_DREAME_STATES = new Set([
  DreameState.Idle,
  DreameState.Charging,
  DreameState.Drying,
  DreameState.Washing,
  DreameState.ChargingCompleted,
]);

const RETURNING_STATUSES = new Set([
  MovaStatus.BackHome,
  MovaStatus.ReturningWashing,
  MovaStatus.ReturningDrain,
]);

/**
 * Operating-mode values that mean returning on both firmware families.
 * Value 3 is GoCharging on MovaState and Paused on DreameState, so it is
 * treated as returning only when device status or charging state agrees.
 * Value 5 is Returning on DreameState and Mopping on MovaState.
 */
const RETURNING_STATES = new Set([
  MovaState.Returning,
  MovaState.ReturningAutoEmpty,
  MovaState.ReturningToDrain,
  DreameState.ReturningWashing,
]);

function toInt(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isCleaningTask(taskStatus) {
  const task = toInt(taskStatus);
  return task !== null && (CLEANING_TASK_ACTIVE.has(task) || CLEANING_TASK_PAUSED.has(task));
}

function isActiveCleaningTask(taskStatus) {
  const task = toInt(taskStatus);
  return task !== null && CLEANING_TASK_ACTIVE.has(task);
}

function isPausedCleaningTask(taskStatus) {
  const task = toInt(taskStatus);
  return task !== null && CLEANING_TASK_PAUSED.has(task);
}

function isTaskCompleted(taskStatus) {
  return toInt(taskStatus) === 0;
}

/**
 * Dock / charging detection uses the same MIOT families as mapping.js,
 * without reading Homey Status, onoff, or vacuumcleaner_state.
 * Dreame Idle and Mova Cleaning share operating-mode value 2, so that
 * value counts as docked only when charging state or device status agrees.
 */
function isAtDock(snapshot = {}) {
  const charge = toInt(snapshot.chargingState);
  const status = toInt(snapshot.status);
  const state = toInt(snapshot.state);

  if (charge !== null && AT_DOCK_CHARGING_STATES.has(charge)) {
    return true;
  }
  if (status !== null && AT_DOCK_STATUSES.has(status)) {
    return true;
  }
  // Idle / sleeping / standby can also appear on the floor after a stop.
  // Count them as docked only when charging state already said so.
  if (status !== null && IDLE_LIKE_STATUSES.has(status)) {
    return false;
  }
  if (state === null || charge === CHARGING_STATE.GoCharging) {
    return false;
  }
  if (state === DreameState.Idle || state === MovaState.Cleaning) {
    return (charge !== null && AT_DOCK_CHARGING_STATES.has(charge))
      || (status !== null && AT_DOCK_STATUSES.has(status));
  }
  if (IDLE_LIKE_MOVA_STATES.has(state)) {
    return false;
  }
  return AT_DOCK_MOVA_STATES.has(state) || AT_DOCK_DREAME_STATES.has(state);
}

function isReturning(snapshot = {}) {
  if (isAtDock(snapshot)) {
    return false;
  }
  const charge = toInt(snapshot.chargingState);
  const status = toInt(snapshot.status);
  const state = toInt(snapshot.state);
  if (charge === CHARGING_STATE.GoCharging) {
    return true;
  }
  if (status !== null && RETURNING_STATUSES.has(status)) {
    return true;
  }
  if (state !== null && RETURNING_STATES.has(state)) {
    return true;
  }
  if (state === MovaState.GoCharging) {
    return status === MovaStatus.BackHome
      || status === MovaStatus.ReturningWashing
      || status === MovaStatus.ReturningDrain
      || charge === CHARGING_STATE.GoCharging;
  }
  if (state === DreameState.Returning) {
    return status !== MovaStatus.Mopping
      && status !== MovaStatus.Sweeping
      && status !== MovaStatus.SweepingAndMopping
      && status !== MovaStatus.Cleaning
      && status !== MovaStatus.SegmentCleaning
      && status !== MovaStatus.ZoneCleaning
      && status !== MovaStatus.SpotCleaning;
  }
  return false;
}

function isErrorSnapshot(snapshot = {}) {
  const status = toInt(snapshot.status);
  const state = toInt(snapshot.state);
  return status === MovaStatus.Error
    || state === MovaState.Error
    || state === DreameState.Error;
}

function emptyCleaningSession() {
  return {
    open: false,
    sawCleaning: false,
    finishArmed: false,
    userCancel: false,
    interrupted: false,
    bootstrapped: false,
    lastTask: null,
    jobMode: null,
    sawVacuumPhase: false,
    sawMopPhase: false,
    holdingForMop: false,
    mopHoldSince: null,
  };
}

function normalizeCleaningSession(raw) {
  const base = emptyCleaningSession();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const jobMode = raw.jobMode === undefined || raw.jobMode === null ? null : toInt(raw.jobMode);
  const mopHoldSince = raw.mopHoldSince === undefined || raw.mopHoldSince === null
    ? null
    : toInt(raw.mopHoldSince);
  return {
    open: Boolean(raw.open),
    sawCleaning: Boolean(raw.sawCleaning),
    finishArmed: Boolean(raw.finishArmed),
    userCancel: Boolean(raw.userCancel),
    interrupted: Boolean(raw.interrupted),
    bootstrapped: Boolean(raw.bootstrapped),
    lastTask: raw.lastTask === undefined || raw.lastTask === null ? null : toInt(raw.lastTask),
    jobMode: jobMode !== null && jobMode >= 0 && jobMode <= 3 ? jobMode : null,
    sawVacuumPhase: Boolean(raw.sawVacuumPhase),
    sawMopPhase: Boolean(raw.sawMopPhase),
    holdingForMop: Boolean(raw.holdingForMop),
    mopHoldSince,
  };
}

function nowMs(options = {}) {
  const n = Number(options.now);
  return Number.isFinite(n) ? n : Date.now();
}

function logicalJobMode(snapshot = {}) {
  const mode = toInt(snapshot.cleaningMode);
  if (mode === null) {
    return null;
  }
  const bits = mode > 3 ? (mode & 0x03) : mode;
  return bits >= 0 && bits <= 3 ? bits : null;
}

function isLiveCleaningStatus(status) {
  return status === MovaStatus.Sweeping
    || status === MovaStatus.Mopping
    || status === MovaStatus.SweepingAndMopping
    || (status !== null && GENERIC_CLEANING_STATUSES.has(status));
}

/**
 * Record logical 4-23 and vacuum/mop phases from MIOT fields.
 * Device status 101/102/103 is the primary phase signal.
 *
 * Operating mode 2-1 is family-dependent: Dreame Mopping is 7 and
 * Sweeping-and-mopping is 12, while MOVA uses 7 for Drying, 12 for Building,
 * and 5 for Mopping. Count an operating-mode mop/vacuum value only when
 * device status is a live cleaning status, and never treat MOVA drying 7
 * at the dock as a mop phase.
 *
 * Homey Status is a fallback only when a caller already mapped it onto the
 * snapshot; the poll path does not pass Homey Status.
 */
function observeSessionSignals(state, snapshot = {}) {
  const mode = logicalJobMode(snapshot);
  if (state.jobMode === null && mode !== null) {
    state.jobMode = mode;
  }

  const status = toInt(snapshot.status);
  const op = toInt(snapshot.state);
  const liveCleaning = isLiveCleaningStatus(status);
  const atDock = isAtDock(snapshot);

  if (status === MovaStatus.Sweeping || (op === DreameState.Sweeping && liveCleaning)) {
    state.sawVacuumPhase = true;
  }
  if (status === MovaStatus.Mopping || status === MovaStatus.SweepingAndMopping) {
    state.sawMopPhase = true;
    if (status === MovaStatus.SweepingAndMopping) {
      state.sawVacuumPhase = true;
    }
  }
  // Dreame mopping is 7. MOVA drying is also 7, including on a between-pass dock.
  if (op === DreameState.Mopping && liveCleaning && !atDock) {
    state.sawMopPhase = true;
  }
  // Dreame Sweeping-and-mopping is 12. MOVA Building is also 12.
  if (op === DreameState.SweepingAndMopping && liveCleaning && !atDock) {
    state.sawMopPhase = true;
    state.sawVacuumPhase = true;
  }
  // MOVA mopping is 5. Dreame Returning is also 5, which is not a cleaning status.
  if (op === MovaState.Mopping && liveCleaning) {
    state.sawMopPhase = true;
  }

  // Sequential Z60 vacuum-and-mop may report a generic cleaning status
  // instead of 101. Count that as the vacuum pass only while mop has not
  // been seen and the job mode still includes a later mop.
  if (
    !state.sawMopPhase
    && (state.jobMode === 2 || state.jobMode === 3)
    && status !== null
    && GENERIC_CLEANING_STATUSES.has(status)
  ) {
    state.sawVacuumPhase = true;
  }

  const homey = snapshot.operationalStatus || snapshot.homeyStatus;
  if (homey === 'cleaning') {
    state.sawVacuumPhase = true;
  }
  if (homey === 'mopping' || homey === 'vacuum_and_mop') {
    state.sawMopPhase = true;
    if (homey === 'vacuum_and_mop') {
      state.sawVacuumPhase = true;
    }
  }
}

function owesMopPass(state) {
  if (state.sawMopPhase) {
    return false;
  }
  if (state.jobMode === 3) {
    return true;
  }
  return state.jobMode === 2 && state.sawVacuumPhase;
}

function mopHoldExpired(state, options = {}) {
  if (state.mopHoldSince === null) {
    return false;
  }
  return nowMs(options) - state.mopHoldSince >= MOP_PASS_HOLD_MS;
}

function shouldHoldForMopPass(state, options = {}) {
  return owesMopPass(state) && !mopHoldExpired(state, options);
}

function clearMopHold(state) {
  state.holdingForMop = false;
  state.mopHoldSince = null;
  return state;
}

function beginMopHold(state, options = {}) {
  if (state.mopHoldSince === null) {
    state.mopHoldSince = nowMs(options);
  }
  state.holdingForMop = true;
  state.finishArmed = true;
  return state;
}

/**
 * Homey Stop / Return to dock while a job is open. The session ends without
 * firing Cleaning finished, even if the robot later parks at the dock.
 */
function markCleaningSessionCancelled(prev) {
  const state = normalizeCleaningSession(prev);
  if (!state.open && !state.finishArmed && !state.userCancel && !state.holdingForMop) {
    return state;
  }
  return {
    ...state,
    open: false,
    finishArmed: false,
    userCancel: true,
    holdingForMop: false,
    mopHoldSince: null,
  };
}

function isCleaningJobInProgress(session) {
  return Boolean(normalizeCleaningSession(session).open);
}

/**
 * Advance the per-device cleaning session from one poll snapshot.
 *
 * User stop vs completed job:
 * - Homey Stop, Return to dock, Clean off, or vacuum state Docked/Charging/Stopped
 *   marks the session cancelled.
 * - Task status 0 while the robot is neither returning nor at the dock is treated
 *   as a stop on the floor, not a finish.
 * - An error during the job marks completion unclear, so Cleaning finished does
 *   not fire even if the robot later docks with task 0.
 * - A completed job is task status returning to 0 after a real cleaning task,
 *   then the robot at the dock or charging, with none of the cancel signals.
 * - Vacuum-then-mop (logical mode 3, or mode 2 after a vacuum pass with no mop
 *   pass yet) can drop task to 0 at the dock between passes. That is a phase
 *   break: keep the session open and do not fire Cleaning finished. The hold
 *   ends when mopping starts, the user cancels, the robot stops on the floor,
 *   or MOP_PASS_HOLD_MS elapses.
 * - MOVAhome Stop / Return can look the same as a finished job that drives home
 *   (task 0, returning, then dock). Those signals are not distinguishable here,
 *   so Homey-originated cancel is explicit and the other cancel paths stay
 *   conservative.
 */
function advanceCleaningSession(prev, snapshot = {}, options = {}) {
  let state = normalizeCleaningSession(prev);
  const boot = Boolean(options.boot) || !state.bootstrapped;
  const result = {
    state,
    started: false,
    finished: false,
    cancelled: false,
    inProgress: false,
  };

  if (options.userCancel) {
    const hadJob = state.open || state.finishArmed || state.holdingForMop;
    state = markCleaningSessionCancelled(state);
    state.bootstrapped = true;
    result.state = state;
    result.cancelled = hadJob;
    result.inProgress = false;
    return result;
  }

  const task = toInt(snapshot.taskStatus);

  // Do not guess from Homey Status when task status is missing.
  if (task === null) {
    if (state.open) {
      observeSessionSignals(state, snapshot);
    }
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = state.open;
    return result;
  }

  if (state.open || isCleaningTask(task)) {
    observeSessionSignals(state, snapshot);
  }

  const cleaning = isCleaningTask(task);
  const completed = isTaskCompleted(task);
  const atDock = isAtDock(snapshot);
  const returning = isReturning(snapshot);
  const error = isErrorSnapshot(snapshot);

  if (state.userCancel) {
    const lastPaused = isPausedCleaningTask(state.lastTask);
    const lastIdle = state.lastTask === 0 || state.lastTask === null;
    const lastNotCleaning = state.lastTask !== null && !isCleaningTask(state.lastTask);
    // A new active clean after the cancelled job paused or went idle is a new
    // session, even if no poll saw task 0. Leftover active cleaning from the
    // cancelled job stays cancelled so a later dock does not fire.
    if (isActiveCleaningTask(task) && (lastPaused || lastIdle || lastNotCleaning)) {
      state = emptyCleaningSession();
      state.open = true;
      state.sawCleaning = true;
      state.interrupted = error;
      state.lastTask = task;
      state.bootstrapped = true;
      observeSessionSignals(state, snapshot);
      result.state = state;
      result.started = !boot;
      result.inProgress = true;
      return result;
    }
    if (cleaning || (!completed && task !== 0)) {
      state.lastTask = task;
      state.bootstrapped = true;
      result.state = state;
      result.inProgress = false;
      return result;
    }
    if (completed && (atDock || !returning)) {
      state = emptyCleaningSession();
    } else {
      state.lastTask = task;
    }
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = false;
    return result;
  }

  if (error && state.open) {
    state.interrupted = true;
  }

  if (cleaning) {
    if (!state.open) {
      state.open = true;
      state.sawCleaning = true;
      state.finishArmed = false;
      state.interrupted = error;
      result.started = !boot;
    } else {
      state.sawCleaning = true;
      state.finishArmed = false;
      if (!error) {
        state.interrupted = false;
      }
    }
    clearMopHold(state);
    observeSessionSignals(state, snapshot);
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = true;
    return result;
  }

  if (state.open && !completed) {
    // Task is not 0: mapping, cruise, docking-paused, mop install, etc.
    // Keep an already open cleaning session; do not start one from these tasks.
    if (state.holdingForMop) {
      clearMopHold(state);
    }
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = true;
    return result;
  }

  if (!state.open) {
    if (boot && completed && atDock) {
      state = emptyCleaningSession();
    }
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = false;
    return result;
  }

  if (!state.sawCleaning) {
    state = emptyCleaningSession();
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    return result;
  }

  // Task 0 on the floor, not returning: the job was stopped, not completed.
  if (!atDock && !returning) {
    state.open = false;
    state.finishArmed = false;
    state.userCancel = true;
    clearMopHold(state);
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    result.cancelled = true;
    result.inProgress = false;
    return result;
  }

  state.finishArmed = true;

  if (state.interrupted) {
    if (atDock) {
      state.open = false;
      state.finishArmed = false;
      clearMopHold(state);
      state.bootstrapped = true;
      result.cancelled = true;
      result.inProgress = false;
    } else {
      result.inProgress = true;
    }
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    return result;
  }

  if (boot && atDock) {
    // App start during a between-pass hold: keep waiting for the mop pass.
    // Do not fire. If the hold already expired, close without firing.
    if (shouldHoldForMopPass(state, options)) {
      beginMopHold(state, options);
      state.lastTask = task;
      state.bootstrapped = true;
      result.state = state;
      result.inProgress = true;
      return result;
    }
    // App start with the robot already idle at the dock: do not fire.
    state = emptyCleaningSession();
    state.lastTask = task;
    state.bootstrapped = true;
    result.state = state;
    result.inProgress = false;
    return result;
  }

  if (atDock) {
    if (shouldHoldForMopPass(state, options)) {
      beginMopHold(state, options);
      state.lastTask = task;
      state.bootstrapped = true;
      result.state = state;
      result.inProgress = true;
      return result;
    }
    result.state = { ...emptyCleaningSession(), lastTask: task, bootstrapped: true };
    result.finished = true;
    result.inProgress = false;
    return result;
  }

  // Task 0 and still returning: keep the session until the dock.
  state.lastTask = task;
  state.bootstrapped = true;
  result.state = state;
  result.inProgress = true;
  return result;
}

module.exports = {
  CLEANING_TASK_ACTIVE,
  CLEANING_TASK_PAUSED,
  MOP_PASS_HOLD_MS,
  emptyCleaningSession,
  normalizeCleaningSession,
  isCleaningTask,
  isTaskCompleted,
  isAtDock,
  isReturning,
  isErrorSnapshot,
  markCleaningSessionCancelled,
  isCleaningJobInProgress,
  advanceCleaningSession,
};
