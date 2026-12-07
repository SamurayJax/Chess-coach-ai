// Opponent pacing. A reply is played when it is ready AND the "opponentWait"
// setting has passed since the user's move landed, so engine thinking time
// counts towards the wait (never wait on top of it, never move earlier).
// While waiting, view.thinking() shows a countdown and a "Beklemeden oyna"
// button that plays the reply as soon as it is ready.
import { abortError } from "./engine.mjs";
import { getSetting } from "./settings.mjs";

// Scripted intro moves (forced opening of a match, first lesson move) play at this fixed pace.
export const BRISK_MS = 1200;
// How long a refutation stays on the board before a wrong move is taken back.
export const HOLD_MS = 1600;

export const waitMs = () => (Number(getSetting("opponentWait")) || 0) * 1000;

/**
 * Pacer for one session. Every wait and sleep can be cancelled at once with
 * cancel(); cancelled promises reject with an AbortError.
 */
export function createPacer(view) {
  const active = new Set();

  function track(start) {
    let stop = () => {};
    const promise = new Promise((resolve, reject) => {
      stop = start(resolve, reject);
    });
    const entry = { stop };
    active.add(entry);
    const done = () => active.delete(entry);
    promise.then(done, done);
    return promise;
  }

  return {
    /**
     * Resolves with the reply's value once it is ready and `ms` has passed
     * since `since`. Rejects with the reply's error, or AbortError on cancel().
     */
    wait(reply, { since = Date.now(), ms = waitMs() } = {}) {
      return track((resolve, reject) => {
        const end = since + ms;
        let state = "pending";
        let value;
        let error;
        let skipped = false;
        let closed = false;
        let timer = 0;
        let ticker = 0;
        const close = () => {
          closed = true;
          clearTimeout(timer);
          clearInterval(ticker);
          view.thinking(null);
        };
        const show = () => {
          if (closed) return;
          view.thinking({
            left: Math.max(0, Math.ceil((end - Date.now()) / 1000)),
            ready: state === "ready",
            skipped,
            onSkip() {
              skipped = true;
              settle();
            },
          });
        };
        const settle = () => {
          if (closed) return;
          if (state === "failed") {
            close();
            reject(error);
          } else if (state === "ready" && (skipped || Date.now() >= end)) {
            close();
            resolve(value);
          } else show();
        };
        Promise.resolve(reply).then((result) => { value = result; state = "ready"; settle(); },
          (problem) => { error = problem; state = "failed"; settle(); });
        if (Date.now() < end) {
          timer = setTimeout(settle, end - Date.now());
          ticker = setInterval(show, 250);
        }
        show();
        return () => {
          if (closed) return;
          close();
          reject(abortError());
        };
      });
    },
    /** A cancellable pause. */
    sleep(ms) {
      return track((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        return () => {
          clearTimeout(timer);
          reject(abortError());
        };
      });
    },
    cancel() {
      for (const entry of [...active]) entry.stop();
      active.clear();
    },
  };
}
