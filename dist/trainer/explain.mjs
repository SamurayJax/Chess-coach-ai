// Explanation panel: best move, steppable principal line, alternatives.
import { expandLine, formatScore, plyLabel, valueFor, pawns } from "./chess-util.mjs";
import { button, h } from "./dom.mjs";

/**
 * A stepper that previews a line on the board.
 * plies: from expandLine(); fen: start position; onHome: draws the start state.
 * One step forward or back slides the piece; longer jumps (or { instant: true }) are shown at once.
 */
export function createStepper(board, fen, plies, { onHome, label = "Hat" } = {}) {
  let index = -1;
  const chips = plies.map((ply, i) => button(plyLabel(ply, i), () => go(i), "tr-chip", { "aria-pressed": "false" }));
  const prev = button("‹", () => go(index - 1), "small-btn", { "aria-label": "Önceki hamle" });
  const next = button("›", () => go(index + 1), "small-btn", { "aria-label": "Sonraki hamle" });
  const home = button("Konuma dön", () => go(-1), "small-btn");
  const node = h("div", { class: "tr-stepper" },
    h("div", { class: "tr-chips", role: "group", "aria-label": label }, chips),
    h("div", { class: "tr-stepper-controls" }, prev, next, home));

  function go(target, { instant = false } = {}) {
    const from = index;
    index = Math.max(-1, Math.min(plies.length - 1, target));
    chips.forEach((chip, i) => {
      chip.setAttribute("aria-pressed", String(i === index));
      chip.classList.toggle("seen", i < index);
    });
    prev.disabled = index < 0;
    next.disabled = index >= plies.length - 1;
    home.disabled = index < 0;
    const shown = index < 0 ? fen : plies[index].after;
    if (!instant && index === from + 1 && board.fen() === (plies[from]?.after ?? fen)) {
      board.animateTo(shown, { lastMove: plies[index].uci, keepMarks: true });
    } else if (!instant && index === from - 1 && board.fen() === plies[from].after) {
      board.animateTo(shown, { lastMove: plies[from].uci, reverse: true, keepMarks: true, highlight: plies[index]?.uci ?? null });
    } else board.setPosition(shown, { keepMarks: true });
    if (index < 0) onHome?.();
    else board.setOverlay({ previewMove: plies[index].uci, preview: plies[index].uci });
  }
  prev.disabled = true;
  home.disabled = true;
  next.disabled = !plies.length;
  return { node, go, index: () => index, length: plies.length };
}

/**
 * Builds the explanation after a puzzle is solved or revealed.
 * lines: engine MultiPV lines for `fen` (may be null if the engine failed).
 */
export function puzzleExplanation({ board, fen, pov, lines, solution, played, gameMove, explanation, onHome }) {
  const parts = [];
  const best = lines?.[0];
  const bestUci = solution?.[0] || best?.pv?.[0];
  const mainPv = best && (!solution || solution.includes(best.pv[0])) ? best.pv : (bestUci ? [bestUci] : []);
  const plies = expandLine(fen, mainPv, 6);
  if (!plies.length) {
    parts.push(h("p", { class: "tr-muted" }, "Bu konum için gösterilecek çözüm yok."));
    return h("div", { class: "tr-explain" }, parts);
  }
  const stepper = createStepper(board, fen, plies, { onHome, label: "En iyi hat" });
  const bestLine = lines?.find((line) => line.pv?.[0] === plies[0].uci);
  parts.push(h("div", { class: "tr-best" },
    h("span", { class: "section-label" }, "En iyi hamle"),
    h("strong", {}, plies[0].san),
    bestLine ? h("span", { class: "tr-eval", title: "Senin açından değerlendirme" }, formatScore(bestLine, fen, pov)) : null));
  parts.push(h("p", { class: "tr-muted tr-small" }, "Ana hat (tahtada adım adım izle):"), stepper.node);

  // The stepper on screen: the main line, or the alternative opened last.
  let shown = stepper;
  const backToMain = button("Ana hatta dön", () => show(stepper, -1), "small-btn", { hidden: true });
  function show(next, start) {
    shown.node.replaceWith(next.node);
    shown = next;
    backToMain.hidden = next === stepper;
    next.go(start);
  }
  parts.push(backToMain);

  const baseValue = valueFor(bestLine || best, fen, pov);
  const others = (lines || []).filter((line) => line.pv?.[0] && line.pv[0] !== plies[0].uci);
  if (others.length) {
    const list = h("ul", { class: "tr-alts" });
    for (const line of others) {
      const alt = expandLine(fen, line.pv, 6);
      if (!alt.length) continue;
      const value = valueFor(line, fen, pov);
      const diff = baseValue !== null && value !== null ? baseValue - value : null;
      const bestMates = baseValue !== null && baseValue > 2900;
      const altMates = value !== null && value > 2900;
      const note = bestMates
        ? (altMates ? "o da mat eder, daha uzun yoldan" : "matı kaçırır")
        : diff === null ? "" : diff <= 5 ? "en iyisi kadar iyi" : "en iyiden " + pawns(diff) + " piyon geride";
      const altStepper = () => show(createStepper(board, fen, alt, { onHome, label: "Alternatif hat" }), 0);

      list.append(h("li", {},
        button(alt[0].san, altStepper, "tr-chip"),
        h("span", { class: "tr-eval" }, formatScore(line, fen, pov)),
        h("small", {}, note)));
    }
    if (list.children.length) parts.push(h("p", { class: "tr-muted tr-small" }, "Motorun beğendiği diğer hamleler:"), list);
  }
  if (played && played !== plies[0].san) parts.push(h("p", { class: "tr-small" }, h("b", {}, "Senin hamlen: "), played));
  if (gameMove) parts.push(h("p", { class: "tr-small" }, h("b", {}, "Maçta oynadığın: "), gameMove));
  if (explanation) parts.push(h("p", { class: "tr-note-text" }, explanation));
  if (!lines) parts.push(h("p", { class: "tr-muted tr-small" }, "Motor çalışmadığı için değerlendirme ve alternatifler gösterilemiyor."));
  return Object.assign(h("div", { class: "tr-explain" }, parts), { stepper });
}
