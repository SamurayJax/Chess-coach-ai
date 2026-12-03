// Interactive training board.
//
// Left button: click a piece, then a highlighted target; or drag the piece and
// drop it on a legal square (it snaps back otherwise). Right button: click a
// square to toggle a ring, drag to draw an arrow (L-shaped for knight jumps).
// The right button never moves a piece. A left click that neither selects a
// piece nor plays a move clears the user's marks. Keyboard: arrow keys move a
// cursor, Enter or Space acts like a click, Escape clears the selection.
import { Chess, PIECE_NAMES, UCI_RE, chessOrNull, pieceListLabel } from "./chess-util.mjs";

const FILES = "abcdefgh";
const SVG = "http://www.w3.org/2000/svg";
const STYLES = {
  user: { color: "#9a5cf0", opacity: .88 },
  best: { color: "#1d8a52", opacity: .86 },
  preview: { color: "#3d8fd6", opacity: .85 },
  wrong: { color: "#d2452f", opacity: .82 },
  threat: { color: "#e8902a", opacity: .9 },
};

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function svg(name, attrs) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function isKnightJump(from, to) {
  const x = Math.abs(FILES.indexOf(from[0]) - FILES.indexOf(to[0]));
  const y = Math.abs(Number(from[1]) - Number(to[1]));
  return x * y === 2;
}

export function createBoard(host, { onMove = () => {}, label = "Antrenman tahtası" } = {}) {
  host.classList.add("tb");
  host.tabIndex = 0;
  host.setAttribute("role", "application");
  host.setAttribute("aria-roledescription", "satranç tahtası");
  host.setAttribute("aria-label", label);
  const grid = el("div", "tb-grid");
  const layer = svg("svg", { class: "tb-arrows", viewBox: "0 0 80 80", "aria-hidden": "true", focusable: "false" });
  const promo = el("div", "tb-promo");
  promo.hidden = true;
  const described = el("span", "visually-hidden");
  described.id = "tb-desc-" + Math.random().toString(36).slice(2, 8);
  host.setAttribute("aria-describedby", described.id);
  host.replaceChildren(grid, layer, promo, described);

  let chess = new Chess();
  let orientation = "w";
  let movable = null;
  let selected = null;
  let cursor = null;
  let keyboard = false;
  let drag = null;
  let right = null;
  let pendingPromotion = null;
  let overlay = {};
  const marks = new Set();
  const arrows = new Map();

  const square = (row, col) => orientation === "w" ? FILES[col] + (8 - row) : FILES[7 - col] + (row + 1);
  function point(sq) {
    const file = FILES.indexOf(sq[0]);
    const rank = Number(sq[1]) - 1;
    const col = orientation === "w" ? file : 7 - file;
    const row = orientation === "w" ? 7 - rank : rank;
    return { x: 5 + 10 * col, y: 5 + 10 * row };
  }

  function squareAt(event) {
    const rect = grid.getBoundingClientRect();
    const col = Math.floor(8 * (event.clientX - rect.left) / rect.width);
    const row = Math.floor(8 * (event.clientY - rect.top) / rect.height);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return square(row, col);
  }

  const canMove = () => movable && chess.turn() === movable && !pendingPromotion;
  const targets = (from) => canMove() && from ? chess.moves({ square: from, verbose: true }) : [];
  function ownsMoves(sq) {
    if (!canMove()) return false;
    const piece = chess.get(sq);
    return Boolean(piece && piece.color === chess.turn() && chess.moves({ square: sq }).length);
  }

  function render() {
    const moves = targets(selected);
    const targetSet = new Map(moves.map((move) => [move.to, move]));
    const lastSquares = overlay.lastMove ? [overlay.lastMove.slice(0, 2), overlay.lastMove.slice(2, 4)] : [];
    const wrongSquares = overlay.wrong ? [overlay.wrong.slice(0, 2), overlay.wrong.slice(2, 4)] : [];
    const previewSquares = overlay.previewMove ? [overlay.previewMove.slice(0, 2), overlay.previewMove.slice(2, 4)] : [];
    const checkSquare = chess.inCheck()
      ? chess.board().flat().find((piece) => piece && piece.type === "k" && piece.color === chess.turn())?.square
      : null;
    const cells = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const sq = square(row, col);
        const cell = el("div", "tb-sq" + ((row + col) % 2 ? " dark" : ""));
        cell.dataset.square = sq;
        if (lastSquares.includes(sq)) cell.classList.add("last");
        if (previewSquares.includes(sq)) cell.classList.add("preview");
        if (wrongSquares.includes(sq)) cell.classList.add("wrong");
        if (sq === selected) cell.classList.add("selected");
        if (sq === overlay.hint) cell.classList.add("hint");
        if (sq === checkSquare) cell.classList.add("check");
        if (keyboard && sq === cursor && document.activeElement === host) cell.classList.add("cursor");
        const target = targetSet.get(sq);
        if (target) cell.classList.add("target", target.captured ? "capture" : "quiet");
        const piece = chess.get(sq);
        if (piece) {
          const img = el("img");
          img.src = "assets/" + piece.color + piece.type + ".png";
          img.alt = "";
          img.draggable = false;
          if (drag?.moved && drag.from === sq) img.classList.add("tb-lifted");
          cell.append(img);
          if (ownsMoves(sq)) cell.classList.add("movable");
        }
        if (row === 7) {
          const coord = el("span", "coord file");
          coord.textContent = sq[0];
          cell.append(coord);
        }
        if (col === 0) {
          const coord = el("span", "coord rank");
          coord.textContent = sq[1];
          cell.append(coord);
        }
        cells.push(cell);
      }
    }
    grid.replaceChildren(...cells);
    described.textContent = (chess.turn() === "w" ? "Sıra beyazda. " : "Sıra siyahta. ") + pieceListLabel(chess);
    paint();
  }

  function addArrow(from, to, style, width = 1.7) {
    const a = point(from);
    const b = point(to);
    const bend = isKnightJump(from, to)
      ? (Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? { x: b.x, y: a.y } : { x: a.x, y: b.y })
      : a;
    const dx = b.x - bend.x;
    const dy = b.y - bend.y;
    const distance = Math.hypot(dx, dy);
    if (!distance) return;
    const ux = dx / distance;
    const uy = dy / distance;
    const tip = { x: b.x - 1.2 * ux, y: b.y - 1.2 * uy };
    const neck = { x: tip.x - 3.4 * ux, y: tip.y - 3.4 * uy };
    const wing = 2.4;
    const group = svg("g", { opacity: style.opacity, "data-arrow": from + to });
    group.append(
      svg("path", {
        d: `M ${a.x} ${a.y} L ${bend.x} ${bend.y} L ${neck.x} ${neck.y}`,
        fill: "none", stroke: style.color, "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round",
      }),
      svg("polygon", {
        points: `${tip.x},${tip.y} ${neck.x - uy * wing},${neck.y + ux * wing} ${neck.x + uy * wing},${neck.y - ux * wing}`,
        fill: style.color,
      }),
    );
    layer.append(group);
  }

  function arrowsOf(value) {
    return (Array.isArray(value) ? value : value ? [value] : []).filter((uci) => typeof uci === "string" && UCI_RE.test(uci));
  }

  function paint() {
    layer.replaceChildren();
    for (const sq of marks) {
      const c = point(sq);
      layer.append(svg("circle", {
        cx: c.x, cy: c.y, r: 4.35, fill: "none", stroke: STYLES.user.color, "stroke-width": .9, opacity: .9, "data-mark": sq,
      }));
    }
    for (const kind of ["preview", "best", "wrong", "threat"]) {
      for (const uci of arrowsOf(overlay[kind])) addArrow(uci.slice(0, 2), uci.slice(2, 4), STYLES[kind]);
    }
    for (const { from, to } of arrows.values()) addArrow(from, to, STYLES.user);
    if (right && right.to && right.to !== right.from) addArrow(right.from, right.to, { ...STYLES.user, opacity: .5 });
    host.dataset.userMarks = String(marks.size);
    host.dataset.userArrows = String(arrows.size);
  }

  function clearUserMarks() {
    if (!marks.size && !arrows.size) return;
    marks.clear();
    arrows.clear();
    paint();
  }

  function finish(move) {
    const uci = move.from + move.to + (move.promotion ?? "");
    const before = chess.fen();
    const played = chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    selected = null;
    overlay = { lastMove: uci };
    render();
    onMove(uci, { before, after: chess.fen(), san: played.san, move: played });
  }

  function attempt(from, to) {
    const options = targets(from).filter((move) => move.to === to);
    if (!options.length) return false;
    if (options.length > 1) {
      openPromotion(from, to, options);
      return true;
    }
    finish(options[0]);
    return true;
  }

  function openPromotion(from, to, options) {
    pendingPromotion = { from, to, options };
    const color = chess.turn();
    const box = el("div", "tb-promo-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Terfi taşını seç");
    const title = el("p");
    title.textContent = "Piyon hangi taşa terfi etsin?";
    box.append(title);
    const row = el("div", "tb-promo-row");
    for (const type of ["q", "r", "b", "n"]) {
      const button = el("button", "tb-promo-choice");
      button.type = "button";
      button.dataset.piece = type;
      button.setAttribute("aria-label", PIECE_NAMES[type][0].toUpperCase() + PIECE_NAMES[type].slice(1));
      const img = el("img");
      img.src = "assets/" + color + type + ".png";
      img.alt = "";
      button.append(img);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const choice = options.find((move) => move.promotion === type);
        closePromotion();
        if (choice) finish(choice);
      });
      row.append(button);
    }
    const cancel = el("button", "small-btn");
    cancel.type = "button";
    cancel.textContent = "Vazgeç";
    cancel.addEventListener("click", (event) => {
      event.stopPropagation();
      closePromotion();
      selected = null;
      render();
    });
    box.append(row, cancel);
    promo.replaceChildren(box);
    promo.hidden = false;
    render();
    row.querySelector("button").focus();
  }

  function closePromotion() {
    pendingPromotion = null;
    promo.hidden = true;
    promo.replaceChildren();
    host.focus({ preventScroll: true });
  }

  // Shared by pointer and keyboard: a primary "press" on a square.
  function press(sq) {
    if (selected && sq !== selected && targets(selected).some((move) => move.to === sq)) {
      attempt(selected, sq);
      return "moved";
    }
    if (sq && ownsMoves(sq)) {
      const was = selected === sq;
      selected = sq;
      render();
      return was ? "reselected" : "selected";
    }
    selected = null;
    clearUserMarks();
    render();
    return "cleared";
  }

  function makeGhost(sq, event) {
    const piece = chess.get(sq);
    const size = grid.getBoundingClientRect().width / 8;
    const ghost = el("img", "tb-ghost");
    ghost.src = "assets/" + piece.color + piece.type + ".png";
    ghost.alt = "";
    ghost.style.width = ghost.style.height = size + "px";
    document.body.append(ghost);
    moveGhost(ghost, event);
    return ghost;
  }

  function moveGhost(ghost, event) {
    const size = parseFloat(ghost.style.width);
    ghost.style.left = event.clientX - size / 2 + "px";
    ghost.style.top = event.clientY - size / 2 + "px";
  }

  function endDrag() {
    drag?.ghost?.remove();
    drag = null;
    grid.querySelector(".drop-hover")?.classList.remove("drop-hover");
  }

  host.addEventListener("contextmenu", (event) => event.preventDefault());
  host.addEventListener("pointerdown", (event) => {
    if (pendingPromotion || event.target.closest(".tb-promo")) return;
    const sq = squareAt(event);
    if (event.button === 2) {
      event.preventDefault();
      if (!sq || drag) return;
      right = { from: sq, to: sq, id: event.pointerId };
      try { host.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
      return;
    }
    if (event.button !== 0 || !sq) return;
    keyboard = false;
    host.focus({ preventScroll: true });
    cursor = sq;
    const wasSelected = selected === sq;
    const result = press(sq);
    if (result === "selected" || result === "reselected") {
      event.preventDefault();
      drag = { from: sq, x: event.clientX, y: event.clientY, id: event.pointerId, moved: false, wasSelected };
      try { host.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
    }
  });
  host.addEventListener("pointermove", (event) => {
    if (right && right.id === event.pointerId) {
      const sq = squareAt(event);
      if (sq && sq !== right.to) {
        right.to = sq;
        paint();
      }
      return;
    }
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 4) {
      drag.moved = true;
      drag.ghost = makeGhost(drag.from, event);
      render();
    }
    if (drag.moved) {
      moveGhost(drag.ghost, event);
      const sq = squareAt(event);
      const hover = grid.querySelector(".drop-hover");
      if (hover?.dataset.square !== sq) {
        hover?.classList.remove("drop-hover");
        if (sq && targets(drag.from).some((move) => move.to === sq)) {
          grid.querySelector(`[data-square="${sq}"]`)?.classList.add("drop-hover");
        }
      }
    }
  });
  host.addEventListener("pointerup", (event) => {
    if (right && right.id === event.pointerId && event.button === 2) {
      const to = squareAt(event) || right.to;
      const from = right.from;
      right = null;
      if (to === from) {
        if (marks.has(from)) marks.delete(from);
        else marks.add(from);
      } else {
        const key = from + to;
        if (arrows.has(key)) arrows.delete(key);
        else arrows.set(key, { from, to });
      }
      paint();
      return;
    }
    if (!drag || drag.id !== event.pointerId) return;
    const current = drag;
    endDrag();
    const sq = squareAt(event);
    if (current.moved) {
      if (!(sq && sq !== current.from && attempt(current.from, sq))) {
        if (!sq) selected = null;
        render();
      }
    } else if (current.wasSelected && sq === current.from) {
      selected = null;
      render();
    }
  });
  host.addEventListener("pointercancel", () => {
    right = null;
    if (drag) {
      endDrag();
      render();
    }
  });
  host.addEventListener("focus", () => { if (!cursor) cursor = square(7, 4); render(); });
  host.addEventListener("blur", () => { if (!host.contains(document.activeElement)) render(); });
  host.addEventListener("keydown", (event) => {
    if (pendingPromotion) {
      if (event.key === "Escape") {
        closePromotion();
        selected = null;
        render();
      }
      return;
    }
    keyboard = true;
    const steps = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (steps[event.key]) {
      event.preventDefault();
      cursor ||= square(7, 4);
      const p = point(cursor);
      const row = Math.min(7, Math.max(0, (p.y - 5) / 10 + steps[event.key][0]));
      const col = Math.min(7, Math.max(0, (p.x - 5) / 10 + steps[event.key][1]));
      cursor = square(row, col);
      render();
    } else if ((event.key === "Enter" || event.key === " ") && cursor) {
      event.preventDefault();
      press(cursor);
    } else if (event.key === "Escape") {
      selected = null;
      render();
    }
  });

  return {
    setPosition(fen, { lastMove = null, keepMarks = false } = {}) {
      const next = chessOrNull(fen);
      if (!next) return false;
      if (!keepMarks && next.fen() !== chess.fen()) {
        marks.clear();
        arrows.clear();
      }
      chess = next;
      selected = null;
      endDrag();
      if (pendingPromotion) closePromotion();
      overlay = { lastMove };
      render();
      return true;
    },
    setOverlay(changes) {
      overlay = { ...overlay, ...changes };
      render();
    },
    clearOverlay(keepLast = true) {
      overlay = keepLast ? { lastMove: overlay.lastMove } : {};
      render();
    },
    setOrientation(color) {
      orientation = color === "b" || color === "black" ? "b" : "w";
      render();
    },
    flip() {
      orientation = orientation === "w" ? "b" : "w";
      render();
    },
    orientation: () => orientation,
    setMovable(color) {
      movable = color || null;
      if (!movable) selected = null;
      host.dataset.movable = movable || "";
      render();
    },
    fen: () => chess.fen(),
    clearUserMarks,
    userAnnotations: () => ({ marks: [...marks], arrows: [...arrows.keys()] }),
    element: host,
  };
}
