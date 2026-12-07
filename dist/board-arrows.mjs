const SVG = "http://www.w3.org/2000/svg";
const files = "abcdefgh";

function makeSvg(name, attrs) {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

function squarePoint(square, flip) {
  const file = files.indexOf(square[0]);
  const rank = Number(square[1]) - 1;
  return { x: 5 + 10 * (flip ? 7 - file : file), y: 5 + 10 * (flip ? rank : 7 - rank) };
}

function screenSquare(x, y, flip) {
  return files[flip ? 7 - x : x] + (flip ? y + 1 : 8 - y);
}

function isKnight(from, to) {
  const x = Math.abs(files.indexOf(from[0]) - files.indexOf(to[0]));
  const y = Math.abs(Number(from[1]) - Number(to[1]));
  return x * y === 2 && x + y === 3;
}

function addArrow(layer, from, to, knight, flip, color, opacity) {
  const a = squarePoint(from, flip);
  const b = squarePoint(to, flip);
  const bend = knight
    ? (Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? { x: b.x, y: a.y } : { x: a.x, y: b.y })
    : a;
  const dx = b.x - bend.x;
  const dy = b.y - bend.y;
  const distance = Math.hypot(dx, dy);
  if (!distance) return;

  const ux = dx / distance;
  const uy = dy / distance;
  const tip = { x: b.x - 1.1 * ux, y: b.y - 1.1 * uy };
  const neck = { x: tip.x - 3.5 * ux, y: tip.y - 3.5 * uy };
  const wing = 2.3;
  const shape = makeSvg("g", { opacity });
  shape.append(
    makeSvg("path", {
      d: `M ${a.x} ${a.y} L ${bend.x} ${bend.y} L ${neck.x} ${neck.y}`,
      fill: "none", stroke: color, "stroke-width": 1.65, "stroke-linecap": "round", "stroke-linejoin": "round",
    }),
    makeSvg("polygon", {
      points: `${tip.x},${tip.y} ${neck.x - uy * wing},${neck.y + ux * wing} ${neck.x + uy * wing},${neck.y - ux * wing}`,
      fill: color,
    }),
  );
  layer.append(shape);
}

export function mountBoardArrows(board) {
  if (!board || board.classList.contains("board-arrow-enabled")) return;
  board.classList.add("board-arrow-enabled");
  const boardWrap = board.closest(".board-wrap") || board;
  const remembered = new WeakMap();
  const controls = document.createElement("div");
  controls.className = "board-arrow-tools";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Tahtaya ok çiz");
  controls.hidden = true;
  const status = document.createElement("span");
  status.className = "board-arrow-status";
  status.setAttribute("role", "status");

  let position, selected, aimed, pointer;
  let mode = null;
  const controlButtons = new Map();
  for (const [type, label] of [["straight", "Düz ok"], ["knight", "At oku"], ["clear", "Temizle"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "small-btn board-arrow-button";
    button.textContent = label;
    controlButtons.set(type, button);
    if (type === "clear") {
      button.setAttribute("aria-label", "Çizdiğim okları temizle");
      button.addEventListener("click", () => {
        annotations().length = 0;
        selected = undefined;
        status.textContent = "Çizdiğin oklar temizlendi.";
        paint();
      });
    } else {
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => {
        setMode(mode === type ? null : type);
        if (mode) board.focus({ preventScroll: true });
      });
    }
    controls.append(button);
  }
  controls.append(status);
  boardWrap.after(controls);

  function annotations() {
    if (!position?.game) return [];
    if (!remembered.has(position.game)) remembered.set(position.game, new Map());
    const gameArrows = remembered.get(position.game);
    if (!gameArrows.has(position.index)) gameArrows.set(position.index, []);
    return gameArrows.get(position.index);
  }

  function paint() {
    if (!position) return;
    board.querySelector(".board-arrow-layer")?.remove();
    const layer = makeSvg("svg", {
      class: "board-arrow-layer", viewBox: "0 0 80 80", "aria-hidden": "true", focusable: "false",
    });
    const { flip, marks } = position;
    for (const [key, color] of [["actual", "#be4332"], ["best", "#167644"]]) {
      const move = marks?.[key];
      if (typeof move !== "string" || !/^[a-h][1-8][a-h][1-8]/.test(move)) continue;
      const from = move.slice(0, 2);
      const to = move.slice(2, 4);
      addArrow(layer, from, to, isKnight(from, to), flip, color, .78);
    }
    const engineMove = board.dataset.engineMove;
    if (/^[a-h][1-8][a-h][1-8]/.test(engineMove || "")) {
      const from = engineMove.slice(0, 2);
      const to = engineMove.slice(2, 4);
      addArrow(layer, from, to, isKnight(from, to), flip, "#167644", .84);
    }
    const arrows = annotations();
    arrows.forEach(({ from, to, knight }) => addArrow(layer, from, to, knight, flip, "#995aee", .9));
    if (selected || (mode && aimed && document.activeElement === board)) {
      const center = squarePoint(selected || aimed, flip);
      layer.append(makeSvg("rect", {
        x: center.x - 4.4, y: center.y - 4.4, width: 8.8, height: 8.8,
        rx: .55, fill: "none", stroke: "#4a238f", "stroke-width": .8,
      }));
    }
    board.append(layer);
    controlButtons.get("clear").disabled = !arrows.length && !selected;
  }

  function setMode(next) {
    mode = next;
    selected = undefined;
    aimed = undefined;
    board.classList.toggle("board-arrow-active", Boolean(mode));
    if (mode) board.tabIndex = 0;
    else board.removeAttribute("tabindex");
    for (const key of ["straight", "knight"]) controlButtons.get(key).setAttribute("aria-pressed", String(mode === key));
    status.textContent = mode
      ? "Başlangıç ve hedef kareyi seç. Klavyede yön tuşları ve Enter kullanılabilir."
      : "";
    paint();
  }

  function storeArrow(from, to) {
    const knight = mode === "knight";
    if (from === to) return false;
    if (knight && !isKnight(from, to)) {
      status.textContent = "At oku için iki kare bir yönde, bir kare diğer yönde seç.";
      return false;
    }
    const arrows = annotations();
    if (!arrows.some((arrow) => arrow.from === from && arrow.to === to && arrow.knight === knight)) {
      arrows.push({ from, to, knight });
    }
    status.textContent = `${from} → ${to} oku çizildi.`;
    return true;
  }

  function choose(square) {
    if (selected && selected !== square) {
      if (storeArrow(selected, square)) selected = undefined;
    } else {
      selected = selected ? undefined : square;
      status.textContent = selected ? "Başlangıç karesi " + selected + ". Hedef kareyi seç." : "Kare seçimi kaldırıldı.";
    }
    paint();
  }

  function squareFromEvent(event) {
    const rect = board.getBoundingClientRect();
    const x = Math.floor(8 * (event.clientX - rect.left) / rect.width);
    const y = Math.floor(8 * (event.clientY - rect.top) / rect.height);
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return screenSquare(x, y, position.flip);
  }

  board.addEventListener("coach:board-drawn", (event) => {
    position = event.detail;
    controls.hidden = false;
    selected = undefined;
    aimed = undefined;
    paint();
  });
  board.addEventListener("coach:engine-arrow", paint);
  // Right drag draws an arrow without switching on a drawing mode.
  let rightDrag;
  board.addEventListener("contextmenu", (event) => { if (position) event.preventDefault(); });
  board.addEventListener("pointerdown", (event) => {
    if (event.button !== 2 || !position) return;
    const square = squareFromEvent(event);
    if (!square) return;
    event.preventDefault();
    rightDrag = { id: event.pointerId, square };
    board.setPointerCapture(event.pointerId);
  });
  board.addEventListener("pointerup", (event) => {
    if (rightDrag?.id !== event.pointerId) return;
    const from = rightDrag.square;
    rightDrag = undefined;
    const to = squareFromEvent(event);
    if (!to || to === from) return;
    const arrows = annotations();
    const knight = isKnight(from, to);
    const index = arrows.findIndex((arrow) => arrow.from === from && arrow.to === to);
    if (index >= 0) arrows.splice(index, 1);
    else arrows.push({ from, to, knight });
    status.textContent = index >= 0 ? `${from} → ${to} oku kaldırıldı.` : `${from} → ${to} oku çizildi.`;
    paint();
  });
  board.addEventListener("pointerdown", (event) => {
    if (!mode || !position || event.button !== 0 || pointer) return;
    const square = squareFromEvent(event);
    if (!square) return;
    event.preventDefault();
    pointer = { id: event.pointerId, square };
    board.setPointerCapture(event.pointerId);
  });
  board.addEventListener("pointerup", (event) => {
    if (pointer?.id !== event.pointerId) return;
    const from = pointer.square;
    pointer = undefined;
    if (!mode) return;
    const to = squareFromEvent(event);
    if (!to) return;
    if (from === to) choose(to);
    else {
      selected = storeArrow(from, to) ? undefined : from;
      paint();
    }
  });
  board.addEventListener("pointercancel", () => { pointer = undefined; });
  board.addEventListener("click", (event) => {
    if (!mode) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  board.addEventListener("keydown", (event) => {
    if (!mode || !position) return;
    if (event.key === "Escape") {
      event.preventDefault();
      controlButtons.get(mode).focus();
      setMode(null);
      return;
    }
    const offsets = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    aimed ||= screenSquare(3, 3, position.flip);
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      choose(aimed);
    } else if (offsets[event.key]) {
      event.preventDefault();
      event.stopPropagation();
      const { x, y } = squarePoint(aimed, position.flip);
      const [dx, dy] = offsets[event.key];
      const bound = (n) => Math.min(7, Math.max(0, n));
      aimed = screenSquare(bound(Math.floor(x / 10) + dx), bound(Math.floor(y / 10) + dy), position.flip);
      status.textContent = "Kare " + aimed + ".";
      paint();
    }
  });
}
