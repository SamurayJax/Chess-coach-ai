// Persistent Stockfish worker with a serial job queue.
//
// dist/engine/stockfish.mjs starts a new worker for every search, which is fine
// for the archive panel but too slow for a training session that searches after
// every move. This wrapper keeps one worker alive, queues jobs, and cancels a
// running job with "stop" so the worker can be reused.
//
// What this build (Stockfish 19 Lite WASM, single thread) reports on "uci":
//   MultiPV 1–256, Skill Level 0–20, UCI_LimitStrength (check),
//   UCI_Elo 1320–3190, Hash, Move Overhead, nodestime, UCI_ShowWDL.
// So strength limiting works through UCI_LimitStrength + UCI_Elo down to
// 1320 Elo; below that only "Skill Level" plus a shallow depth is available
// (see strengthFor in opponent.mjs).
import { parseLine } from "../engine/stockfish.mjs";

const engineUrl = new URL("../engine/stockfish-19-lite-single.js", import.meta.url);
const JOB_TIMEOUT = 40000;

export const abortError = () => new DOMException("Analiz durduruldu.", "AbortError");
export const isAbort = (error) => error?.name === "AbortError";

export function createEngine() {
  let worker = null;
  let booting = null;
  let failure = null;
  let sent = new Map();
  let lineHandler = null;
  const queue = [];
  let current = null;

  function reset(reason) {
    worker?.terminate();
    worker = null;
    booting = null;
    sent = new Map();
    lineHandler = null;
    if (current) {
      const job = current;
      current = null;
      clearTimeout(job.timer);
      job.reject(reason || abortError());
    }
  }

  function boot() {
    if (failure) return Promise.reject(failure);
    if (booting) return booting;
    booting = new Promise((resolve, reject) => {
      let stage = "uci";
      try {
        worker = new Worker(engineUrl);
      } catch {
        failure = new Error("Bu tarayıcı Stockfish motorunu başlatamadı.");
        reject(failure);
        return;
      }
      const timer = setTimeout(() => {
        failure = new Error("Stockfish zamanında yüklenemedi.");
        reset(failure);
        reject(failure);
      }, 20000);
      worker.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        for (const raw of event.data.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          if (stage === "uci" && line === "uciok") {
            stage = "ready";
            worker.postMessage("setoption name Hash value 16");
            worker.postMessage("isready");
          } else if (stage === "ready" && line === "readyok") {
            stage = "run";
            clearTimeout(timer);
            resolve();
          } else if (stage === "run") {
            lineHandler?.(line);
          }
        }
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        clearTimeout(timer);
        failure = new Error("Stockfish yüklenemedi. Sayfayı HTTP üzerinden açıp tekrar dene.");
        reject(failure);
        reset(failure);
      };
      worker.postMessage("uci");
    });
    return booting;
  }

  function setOption(name, value) {
    const text = String(value);
    if (sent.get(name) === text) return;
    sent.set(name, text);
    worker.postMessage("setoption name " + name + " value " + text);
  }

  async function pump() {
    if (current || !queue.length) return;
    const job = queue.shift();
    current = job;
    try {
      await boot();
    } catch (error) {
      current = null;
      job.reject(error);
      pump();
      return;
    }
    if (current !== job) return;
    if (job.cancelled) {
      current = null;
      job.reject(abortError());
      pump();
      return;
    }
    const ranks = new Map();
    const lines = () => [...ranks.values()].sort((a, b) => a.rank - b.rank);
    const options = {
      MultiPV: job.multiPv,
      "UCI_LimitStrength": job.limit?.elo ? "true" : "false",
      "Skill Level": job.limit?.skill ?? 20,
      ...(job.limit?.elo ? { "UCI_Elo": job.limit.elo } : {}),
    };
    for (const [name, value] of Object.entries(options)) setOption(name, value);
    lineHandler = (line) => {
      const best = line.match(/^bestmove (\S+)/)?.[1];
      if (best) {
        lineHandler = null;
        clearTimeout(job.timer);
        current = null;
        if (job.cancelled) job.reject(abortError());
        else job.resolve({ bestMove: ["(none)", "0000"].includes(best) ? null : best, lines: lines() });
        pump();
        return;
      }
      const info = parseLine(line);
      if (info) ranks.set(info.rank, info);
    };
    job.timer = setTimeout(() => {
      // A hung worker is replaced; the next job boots a fresh one.
      reset(new Error("Motor süre sınırına ulaştı."));
      pump();
    }, JOB_TIMEOUT);
    worker.postMessage("position fen " + job.fen);
    const parts = ["go"];
    if (job.depth) parts.push("depth", job.depth);
    if (job.movetime) parts.push("movetime", job.movetime);
    if (job.nodes) parts.push("nodes", job.nodes);
    if (job.searchMoves?.length) parts.push("searchmoves", ...job.searchMoves);
    worker.postMessage(parts.join(" "));
  }

  return {
    /**
     * search(fen, { depth, movetime, nodes, multiPv, searchMoves, limit:{elo|skill} })
     * → { promise, cancel }. Scores in the result are from the side to move.
     */
    search(fen, options = {}) {
      let job;
      const promise = new Promise((resolve, reject) => {
        job = {
          fen,
          depth: options.depth,
          movetime: options.movetime,
          nodes: options.nodes,
          // The build allows 256; 64 is enough for the mistake probe in opponent.mjs.
          multiPv: Math.max(1, Math.min(64, options.multiPv || 1)),

          searchMoves: options.searchMoves,
          limit: options.limit,
          resolve, reject, cancelled: false,
        };
      });
      queue.push(job);
      pump();
      return {
        promise,
        cancel() {
          if (job.cancelled) return;
          job.cancelled = true;
          const index = queue.indexOf(job);
          if (index >= 0) {
            queue.splice(index, 1);
            job.reject(abortError());
          } else if (current === job && worker && lineHandler) {
            worker.postMessage("stop");
          }
        },
      };
    },
    warm() { return boot(); },
    failed: () => failure,
    terminate() {
      queue.splice(0).forEach((job) => job.reject(abortError()));
      reset();
    },
  };
}

/**
 * Cached analysis on top of an engine. Results are cached per FEN + options.
 * Every handle registered here can be cancelled at once with cancelAll().
 */
export function createAnalyzer(engine) {
  const cache = new Map();
  const running = new Map();
  return {
    analyse(fen, { depth = 14, multiPv = 3, searchMoves } = {}) {
      const key = [fen, depth, multiPv, searchMoves?.join(",") || ""].join("|");
      if (cache.has(key)) return cache.get(key);
      const handle = engine.search(fen, { depth, multiPv, searchMoves });
      running.set(handle, key);
      const promise = handle.promise.finally(() => running.delete(handle));
      cache.set(key, promise);
      promise.catch(() => { if (cache.get(key) === promise) cache.delete(key); });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return promise;
    },
    cancelAll() {
      // Drop the cache entries now: a session opened right after this (same
      // position) must start a new search, not get the cancelled one.
      for (const [handle, key] of running) {
        cache.delete(key);
        handle.cancel();
      }
      running.clear();
    },

  };
}

// Score helpers. Mates are mapped to ±3000 so they compare with centipawns.
export function lineValue(line) {
  if (!line) return null;
  if (Number.isInteger(line.mate)) return line.mate > 0 ? 3000 - line.mate : -3000 - line.mate;
  return Number.isFinite(line.cp) ? Math.max(-2999, Math.min(2999, line.cp)) : null;
}
