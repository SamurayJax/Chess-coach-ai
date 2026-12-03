import { Chess } from './engine/vendor/chess.mjs';

const uciOf = move => move.from + move.to + (move.promotion ?? '');
const sanKey = text => text.trim().replace(/0/g, 'O').replace(/[+#?!]+$/, '');

function candidateMoves(data) {
  return (data?.games ?? []).flatMap(game =>
    game.result === 'loss' ? game.frames.flatMap((frame, index) =>
      ['blunder', 'mistake'].includes(frame[3]) && frame[2]
        ? [{ game, index, key: game.id + ':' + index }]
        : [],
    ) : [],
  );
}

function shuffle(values) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

function firstMove(result, moves) {
  const choices = [result?.bestMove, result?.lines?.[0]?.pv?.[0]];
  return choices.map(uci => moves.find(move => uciOf(move) === uci)).find(Boolean);
}

export function mountMistakePractice(root, { getData, positionFor, createSearch, drawBoard }) {
  const find = name => root.querySelector('[data-puzzle-' + name + ']');
  const ui = Object.fromEntries([
    'context', 'next', 'content', 'board', 'form', 'move', 'check',
    'promotion', 'promotion-box', 'reveal', 'cancel', 'answer',
    'line', 'original', 'status',
  ].map(name => [name, find(name)]));

  let pool = null;
  let remaining = [];
  let puzzle = null;
  let lastKey = null;
  let selectedSquare = null;
  let promotionMoves = [];
  let search = null;
  let evaluation = null;
  let revision = 0;
  let shown = false;

  function status(text = '', tone = '') {
    ui.status.textContent = text;
    ui.status.dataset.tone = tone;
  }

  function setControls() {
    const busy = Boolean(search);
    ui.board.dataset.active = String(Boolean(puzzle && !busy && !shown));
    ui.move.disabled = busy || shown;
    ui.check.disabled = busy || shown;
    ui.reveal.disabled = busy || shown;
    ui.cancel.hidden = !busy;
    ui.reveal.setAttribute('aria-expanded', String(shown));
  }

  function stop() {
    revision++;
    const running = search;
    search = null;
    running?.cancel();
    setControls();
  }

  function clearSelection() {
    selectedSquare = null;
    promotionMoves = [];
    ui.promotion.value = '';
    ui['promotion-box'].hidden = true;
  }

  function renderBoard() {
    if (!puzzle) return;
    const marks = shown && evaluation ? { best: uciOf(evaluation.move) } : {};
    drawBoard(ui.board, puzzle.game, puzzle.index, puzzle.game.color === 'black', marks);
    for (const square of ui.board.querySelectorAll('.square[data-square]')) {
      square.classList.toggle('is-puzzle-selected', square.dataset.square === selectedSquare);
    }
  }

  function openPuzzle() {
    stop();
    pool ??= candidateMoves(getData()).flatMap(entry => {
      try {
        const position = positionFor(entry.game, entry.index);
        const ownTurn = entry.game.color === 'white' ? 'w' : 'b';
        if (position.fen.split(' ')[1] !== ownTurn) return [];
        const moves = new Chess(position.fen).moves({ verbose: true });
        return moves.length ? [{ ...entry, position, moves }] : [];
      } catch {
        // The archive remains usable when a legacy position cannot be replayed.
        return [];
      }
    });
    if (!remaining.length) {
      remaining = shuffle([...pool]);
      if (remaining.length > 1 && remaining.at(-1).key === lastKey) {
        [remaining[0], remaining[remaining.length - 1]] = [remaining[remaining.length - 1], remaining[0]];
      }
    }
    puzzle = null;
    evaluation = null;
    shown = false;
    clearSelection();
    ui.move.value = '';
    ui.answer.hidden = true;
    status();

    puzzle = remaining.pop() ?? null;

    ui.content.hidden = !puzzle;
    setControls();
    if (!puzzle) {
      ui.context.textContent = 'Bu rapordaki mağlubiyetlerde yeniden oynatılabilen hata konumu bulunamadı.';
      return;
    }
    lastKey = puzzle.key;
    const fields = puzzle.position.fen.split(' ');
    const side = fields[1] === 'w' ? 'Beyaz' : 'Siyah';
    ui.context.textContent = side + ' oynar · ' + fields[5] + '. hamle';
    ui.next.textContent = 'Başka bulmaca';
    renderBoard();
  }

  function showAnswer() {
    shown = true;
    clearSelection();
    const line = evaluation.result.lines?.find(item => item.pv?.[0] === uciOf(evaluation.move));
    const board = new Chess(puzzle.position.fen);
    const sans = [];
    for (const uci of line?.pv?.slice(0, 4) ?? []) {
      try {
        const options = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
        if (uci.length === 5) options.promotion = uci[4];
        sans.push(board.move(options).san);
      } catch {
        break;
      }
    }
    ui.line.textContent = 'Stockfish önerisi · ' + (sans.length ? sans.join(' ') : evaluation.move.san);
    ui.original.textContent = 'Maçta oynadığın hamle · ' + puzzle.game.frames[puzzle.index][1];
    ui.answer.hidden = false;
    setControls();
    renderBoard();
  }

  async function judge(candidate) {
    if (!puzzle || search || shown) return;
    const currentPuzzle = puzzle;
    const request = ++revision;
    try {
      if (!evaluation) {
        status('Stockfish konumu inceliyor…');
        search = createSearch(puzzle.position, { depth: 16, multiPv: 3 });
        setControls();
        const result = await search.promise;
        if (request !== revision || currentPuzzle !== puzzle) return;
        const move = firstMove(result, puzzle.moves);
        if (!move) throw new Error('Motor geçerli bir hamle döndürmedi.');
        evaluation = { result, move };
      }
      if (!candidate) {
        showAnswer();
        status('Motorun önerisi gösterildi.');
      } else if (uciOf(candidate) === uciOf(evaluation.move)) {
        showAnswer();
        status('Doğru. ' + candidate.san + ' Stockfish’in ilk tercihi.', 'good');
      } else {
        const known = evaluation.result.lines?.find(line => line.pv?.[0] === uciOf(candidate));
        if (known?.rank > 1) {
          status(candidate.san + ' motorun ' + known.rank + '. tercihi. İlk tercihi aramaya devam edebilirsin.');
        } else {
          status(candidate.san + ' yasal bir hamle. Bu aramada motor başka bir hamleyi ilk sıraya koydu.');
        }
      }
    } catch {
      if (request === revision && currentPuzzle === puzzle) {
        status('Analiz tamamlanamadı. Hamleyi yeniden kontrol edebilir ya da çözümü tekrar isteyebilirsin.', 'problem');
      }
    } finally {
      if (request === revision && currentPuzzle === puzzle) {
        search = null;
        setControls();
        if (candidate && !shown) {
          ui.move.focus();
          ui.move.select();
        }
      }
    }
  }

  ui.next.addEventListener('click', openPuzzle);
  ui.cancel.addEventListener('click', () => {
    stop();
    status('Analiz durduruldu.');
    ui.reveal.focus();
  });
  ui.reveal.addEventListener('click', () => judge(null));
  ui.form.addEventListener('submit', event => {
    event.preventDefault();
    if (!puzzle || search || shown) return;
    const entry = ui.move.value.trim();
    const move = puzzle.moves.find(move =>
      uciOf(move) === entry.toLowerCase() || sanKey(move.san) === sanKey(entry),
    );
    if (!move) {
      status('Bu konumda yasal bir hamle gir. Örneğin Nf3 veya g1f3 biçimini kullan.', 'problem');
      ui.move.focus();
      return;
    }
    judge(move);
  });
  ui.promotion.addEventListener('change', () => {
    const choice = promotionMoves.find(move => move.promotion === ui.promotion.value);
    if (!choice) return;
    ui.move.value = choice.san;
    clearSelection();
    renderBoard();
    ui.check.focus();
  });
  ui.board.addEventListener('click', event => {
    if (!puzzle || search || shown) return;
    const square = event.target.closest('.square[data-square]')?.dataset.square;
    if (!square) return;
    const available = puzzle.moves.filter(move => move.from === selectedSquare && move.to === square);
    if (available.length > 1) {
      promotionMoves = available;
      ui['promotion-box'].hidden = false;
      ui.promotion.focus();
      return;
    }
    if (available.length === 1) {
      ui.move.value = available[0].san;
      clearSelection();
      renderBoard();
      return;
    }
    const choose = square !== selectedSquare && puzzle.moves.some(move => move.from === square);
    clearSelection();
    selectedSquare = choose ? square : null;
    renderBoard();
  });

  return {
    reset() {
      stop();
      pool = null;
      remaining = [];
      puzzle = null;
      lastKey = null;
      evaluation = null;
      shown = false;
      clearSelection();
      ui.move.value = '';
      ui.answer.hidden = true;
      ui.board.replaceChildren();
      ui.content.hidden = true;
      ui.context.textContent = 'Kaybettiğin maçlardan rastgele bir pozisyon seç.';
      ui.next.textContent = 'Rastgele bulmaca';
      status();
      setControls();
    },
  };
}
