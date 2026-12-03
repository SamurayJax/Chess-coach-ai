const engineUrl = new URL("./stockfish-19-lite-single.js", import.meta.url);

export function parseLine(line) {
  if (!line.startsWith("info ") || /\b(?:lowerbound|upperbound)\b/.test(line)) return null;
  const depth = line.match(/\bdepth (\d+)/)?.[1];
  const score = line.match(/\bscore (cp|mate) (-?\d+)/);
  const pv = line.match(/\bpv (.+)$/)?.[1];
  if (!depth || !score || !pv) return null;
  return {
    depth: Number(depth),
    rank: Number(line.match(/\bmultipv (\d+)/)?.[1] || "1"),
    cp: score[1] === "cp" ? Number(score[2]) : null,
    mate: score[1] === "mate" ? Number(score[2]) : null,
    pv: pv.trim().split(/\s+/),
  };
}

export function createSearch(position, options = {}) {
  const { depth = 14, multiPv = 2, searchMove, onUpdate = () => {} } = options;
  const ranks = new Map();
  const lines = () => [...ranks.values()].sort((a, b) => a.rank - b.rank);
  let worker;
  let timer;
  let settled = false;
  let rejectSearch;
  const finish = (callback, payload) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    worker?.terminate();
    callback(payload);
  };

  const promise = new Promise((resolve, reject) => {
    rejectSearch = reject;
    try {
      worker = new Worker(engineUrl);
      let stage = "uci";
      worker.onmessage = (event) => {
        if (settled || typeof event.data !== "string") return;
        for (const raw of event.data.split(/\r?\n/)) {
          const line = raw.trim();
          if (stage === "uci" && line === "uciok") {
            stage = "ready";
            worker.postMessage("setoption name Hash value 16");
            worker.postMessage("setoption name MultiPV value " + multiPv);
            worker.postMessage("isready");
          } else if (stage === "ready" && line === "readyok") {
            stage = "search";
            worker.postMessage(position.command);
            worker.postMessage("go depth " + depth + (searchMove ? " searchmoves " + searchMove : ""));
          } else if (stage === "search") {
            const best = line.match(/^bestmove (\S+)/)?.[1];
            if (best) {
              finish(resolve, { bestMove: ["(none)", "0000"].includes(best) ? null : best, lines: lines() });
              break;
            }
            const info = parseLine(line);
            if (info) {
              ranks.set(info.rank, info);
              onUpdate(lines());
            }
          }
        }
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        finish(reject, new Error("Stockfish yüklenemedi. Sayfayı HTTP(S) üzerinden açıp tekrar dene."));
      };
      timer = setTimeout(() => finish(reject, new Error("Motor süre sınırına ulaştı. Hızlı analizi dene.")), 45000);
      worker.postMessage("uci");
    } catch {
      finish(reject, new Error("Bu tarayıcı Stockfish motorunu başlatamadı."));
    }
  });

  return {
    promise,
    cancel() {
      finish(rejectSearch, new DOMException("Analiz durduruldu.", "AbortError"));
    },
  };
}
