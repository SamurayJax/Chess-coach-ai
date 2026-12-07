import { variation } from "./engine/position.mjs";
import { createSearch } from "./engine/stockfish.mjs";

function scoreLabel(line, fen) {
  const side = fen.split(" ")[1] === "w" ? 1 : -1;
  if (Number.isInteger(line.mate)) {
    const distance = line.mate * side;
    return distance ? (distance > 0 ? "Beyaz" : "Siyah") + " · Mat " + Math.abs(distance) : "Mat";
  }
  return (line.cp * side / 100).toLocaleString("tr-TR", {
    signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}

// getPosition() -> { key, fen, command } of the board, or null. onBest(uci, fen) gets the best move (null to clear).
export function mountEnginePanel(root, getPosition, onBest = () => {}) {
  const button = root.querySelector("button");
  const depth = root.querySelector("select");
  const status = root.querySelector("[role=status]");
  const rows = root.querySelector("ol");
  let search;
  let contextKey;
  let generation = 0;
  let pending = 0;
  let enabled = false;

  let bestMove;
  let bestFen;
  function markBoard() {
    const valid = typeof bestMove === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(bestMove);
    onBest(valid ? bestMove : null, bestFen);
  }

  function renderLines(lines, fen) {
    bestMove = lines[0]?.pv[0];
    bestFen = fen;
    markBoard();
    rows.replaceChildren(...lines.flatMap((line) => {
      const moves = variation(fen, line.pv);
      if (!moves) return [];
      const row = document.createElement("li");
      const score = document.createElement("strong");
      const san = document.createElement("span");
      score.textContent = scoreLabel(line, fen);
      san.textContent = moves;
      row.append(score, san);
      return [row];
    }));
  }

  function cancelCurrent() {
    generation++;
    clearTimeout(pending);
    search?.cancel();
    search = null;
    bestMove = null;
    markBoard();
    rows.replaceChildren();
  }

  function stop() {
    enabled = false;
    contextKey = undefined;
    cancelCurrent();
    button.textContent = "Konumu analiz et";
    button.setAttribute("aria-pressed", "false");
    status.textContent = "";
  }

  function queue(force = false) {
    if (!enabled) return;
    const current = getPosition();
    if (!current) {
      stop();
      return;
    }
    if (!force && contextKey === current.key) {
      markBoard();
      return;
    }
    contextKey = current.key;
    cancelCurrent();
    const id = generation;
    status.textContent = "Konum hazırlanıyor…";
    pending = setTimeout(async () => {
      try {
        const position = current;
        const limit = Number(depth.value);
        status.textContent = "Stockfish çalışıyor…";
        search = createSearch(position, {
          depth: limit, multiPv: 2,
          onUpdate(lines) {
            if (id !== generation || !lines.length) return;
            const level = lines[0].depth;
            // UCI reports many updates. Keep status changes sparse for screen readers.
            if (level > 4 && level % 3 === 0) status.textContent = "Derinlik " + level + " / " + limit;
            renderLines(lines, position.fen);
          },
        });
        const result = await search.promise;
        if (id !== generation) return;
        renderLines(result.lines, position.fen);
        status.textContent = result.bestMove
          ? "Derinlik " + (result.lines[0]?.depth || limit) + " · Beyaz açısından"
          : "Bu konumda oynanabilir hamle yok.";
      } catch (error) {
        if (id !== generation) return;
        stop();
        status.textContent = error.message;
      }
    }, 140);
  }

  button.addEventListener("click", () => {
    if (enabled) {
      stop();
      return;
    }
    enabled = true;
    button.textContent = "Motoru durdur";
    button.setAttribute("aria-pressed", "true");
    queue(true);
  });
  depth.addEventListener("change", () => queue(true));
  return { refresh: queue, stop };
}
