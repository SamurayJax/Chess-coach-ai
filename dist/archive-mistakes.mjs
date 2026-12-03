// "Bu maçın en büyük hataları" under the archive move list.
import { gameMistakes } from "./trainer/queue.mjs";

const plyLabel = (ply, san) => Math.ceil(ply / 2) + (ply % 2 ? "." : "…") + san;
const pawnText = (cp) => (cp / 100).toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountArchiveMistakes(root, coach) {
  const list = el("ol", "mistake-rows");
  const empty = el("p", "mistake-empty", "Bu maçta belirgin bir hatan yok.");
  root.append(el("h3", "mistake-head", "Bu maçın en büyük hataları"), list, empty);
  let shownGame = null;
  let rows = [];

  function render() {
    const archive = coach.getArchive?.();
    root.hidden = !archive;
    if (!archive) return;
    const { game, index } = archive;
    if (game !== shownGame) {
      shownGame = game;
      rows = gameMistakes(game).map((move) => {
        const jump = el("button", "mistake-jump");
        jump.type = "button";
        const size = move.loss !== null
          ? "≈" + pawnText(move.loss) + " piyon" + (move.mate ? " · mat farkı" : "")
          : move.cls === "blunder" ? "büyük hata" : "hata";
        jump.append(el("b", "", plyLabel(move.ply, move.san)), el("small", "", size));
        jump.title = "Tahtayı bu hamleden önceki konuma getir";
        jump.addEventListener("click", () => coach.setArchiveStep?.(move.ply - 1));
        const row = el("li");
        row.dataset.step = String(move.ply - 1);
        row.append(jump);
        const id = "oto:" + game.id + ":" + move.ply;
        if (coach.trainer?.hasItem?.(id)) {
          const practice = el("a", "text-link", "Antrenmanda çöz");
          practice.href = "#antrenman";
          practice.addEventListener("click", (event) => {
            event.preventDefault();
            coach.trainer.requestOpen(id);
            location.hash = "antrenman";
          });
          row.append(practice);
        }
        return row;
      });
      list.replaceChildren(...rows);
      empty.hidden = rows.length > 0;
    }
    for (const row of rows) {
      const active = Number(row.dataset.step) === index;
      row.classList.toggle("current", active);
      row.firstChild.setAttribute("aria-pressed", String(active));
    }
  }

  window.addEventListener("coach:archive-position", render);
  window.addEventListener("coach:snapshot", () => { shownGame = null; });
  render();
  return { render: () => { shownGame = null; render(); } };
}
