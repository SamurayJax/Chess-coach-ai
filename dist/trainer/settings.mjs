// Small persisted user settings shared by the trainer screens.
//
// One JSON object in localStorage under KEY. Missing, corrupt or out-of-range
// values fall back to the defaults; an unavailable localStorage just means the
// values live for this page only. Changes made in another tab arrive through
// the storage event and are announced like local ones.
export const WAIT_OPTIONS = [0, 2, 5, 8]; // seconds the opponent waits before moving
export const PACE_OPTIONS = [2, 5, 8]; // seconds per move in game replay

const KEY = "chess-coach-settings";
const DEFAULTS = { opponentWait: 5, replayPace: 5, slideMs: 800 };
const VALID = {
  opponentWait: (value) => WAIT_OPTIONS.includes(value),
  replayPace: (value) => PACE_OPTIONS.includes(value),
  slideMs: (value) => Number.isInteger(value) && value >= 0 && value <= 3000,
};
const listeners = new Set();

// Real numbers and non-blank numeric strings only; anything else is NaN (and fails validation).
const toNumber = (value) => typeof value === "string" && value.trim() !== "" ? Number(value) : typeof value === "number" ? value : NaN;

function clean(raw) {
  const result = { ...DEFAULTS };
  if (raw && typeof raw === "object") {
    for (const name of Object.keys(DEFAULTS)) {
      const value = toNumber(raw[name]);
      if (VALID[name](value)) result[name] = value;
    }
  }
  return result;
}

function load() {
  try { return clean(JSON.parse(localStorage.getItem(KEY))); } catch { return { ...DEFAULTS }; }
}

let current = load();

function announce(previous) {
  for (const name of Object.keys(DEFAULTS)) {
    if (previous[name] === current[name]) continue;
    for (const fn of [...listeners]) {
      try { fn(name, current[name]); } catch (error) { console.error(error); }
    }
  }
}

/** Returns the current value of "opponentWait", "replayPace" or "slideMs"; undefined for unknown names. */
export function getSetting(name) {
  return current[name];
}

/** Validates, stores and announces a value. Returns false (and changes nothing) for unknown names or invalid values. */
export function setSetting(name, value) {
  if (!(name in DEFAULTS)) return false;
  const number = toNumber(value);
  if (!VALID[name](number)) return false;
  const previous = current;
  current = { ...current, [name]: number };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage unavailable: keep in memory */ }
  announce(previous);
  return true;
}

/** Calls fn(name, value) after each changed setting, local or from another tab. Returns an unsubscribe function. */
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Piece slide duration in ms; at most 200 when the user prefers reduced motion. */
export function slideMs() {
  const value = current.slideMs;
  return reducedMotion() ? Math.min(value, 200) : value;
}

export function reducedMotion() {
  try { return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; } catch { return false; }
}

try {
  globalThis.addEventListener?.("storage", (event) => {
    if (event.key !== KEY && event.key !== null) return;
    const previous = current;
    current = load();
    announce(previous);
  });
} catch { /* no window */ }
