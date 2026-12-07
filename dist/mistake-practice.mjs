import { Chess } from './engine/vendor/chess.mjs';

// Interactive puzzle trainer built from the player's own lost games.
// Moves: click from/to or drag a piece. Right click marks a square,
// right drag draws an arrow. Engine explanations rely only on lines that
// Stockfish returned and that chess.js replayed as legal.

const SVG = 'http://www.w3.org/2000/svg';
const FILES = 'abcdefgh';
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE = { k: 'şah', q: 'vezir', r: 'kale', b: 'fil', n: 'at', p: 'piyon' };
const COLORS = {
  user: '#f0a23a', best: '#2f9e5f', reply: '#d0453a', alt: '#4f8fe0', played: '#b07ae8',
};
const ROOT_DEPTH = 16;
const MOVE_DEPTH = 14;
const CLOSE_CP = 35;

const uciOf = move => move.from + move.to + (move.promotion ?? '');
const sanKey = text => text.trim().replace(/0/g, 'O').replace(/[+#?!]+$/, '');
const pawnText = cp => (cp / 100).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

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

function moveFromUci(uci) {
  const move = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  if (uci.length === 5) move.promotion = uci[4];
  return move;
}

// Score from the point of view of the side to move in the searched position.
export function scoreValue(line) {
  if (!line) return null;
  if (Number.isInteger(line.mate)) return line.mate > 0 ? 100000 - line.mate : -100000 - line.mate;
  return Number.isFinite(line.cp) ? line.cp : null;
}

export function scoreText(line, flipSign = false) {
  if (!line) return '—';
  if (Number.isInteger(line.mate)) {
    const mate = flipSign ? -line.mate : line.mate;
    return mate > 0 ? mate + ' hamlede mat ediyorsun' : (mate < 0 ? Math.abs(mate) + ' hamlede mat oluyorsun' : 'Mat');
  }
  const cp = flipSign ? -line.cp : line.cp;
  return (cp / 100).toLocaleString('tr-TR', { signDisplay: 'always', minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function material(chess, color) {
  let total = 0;
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece) total += (piece.color === color ? 1 : -1) * VALUE[piece.type];
    }
  }
  return total;
}

// Replays a principal variation and returns SAN steps with resulting FENs.
export function replay(fen, pv, limit = 10) {
  const chess = new Chess(fen);
  const steps = [];
  for (const uci of pv.slice(0, limit)) {
    try {
      const move = chess.move(moveFromUci(uci));
      steps.push({ uci, san: move.san, fen: chess.fen(), move });
    } catch {
      break;
    }
  }
  return steps;
}

function moveLabel(fen, plyOffset, san) {
  const fields = fen.split(' ');
  const white = (fields[1] === 'w') === (plyOffset % 2 === 0);
  const number = Number(fields[5]) + Math.floor((plyOffset + (fields[1] === 'b' ? 1 : 0)) / 2);
  return number + (white ? '.' : '…') + san;
}

export function lineText(fen, steps) {
  return steps.map((step, i) => (i === 0 || moveLabel(fen, i, '').endsWith('.')) ? moveLabel(fen, i, step.san) : step.san).join(' ');
}

// Short Turkish explanation built from a verified line.
export function explain(fen, line, { perspective, mine = true } = {}) {
  const mover = perspective ?? fen.split(' ')[1];
  const steps = replay(fen, line.pv, 8);
  if (!steps.length) return '';
  const start = material(new Chess(fen), mover);
  const notes = [];
  const first = steps[0].move;
  if (first.captured) notes.push(PIECE[first.captured] + ' alıyor');
  if (first.san.includes('#')) return notes.concat('mat ediyor').join(', ');
  if (first.san.includes('+')) notes.push('şah çekiyor');
  if (first.promotion) notes.push(PIECE[first.promotion] + ' terfisi yapıyor');
  if (!notes.length) notes.push('sessiz bir hamle');

  if (Number.isInteger(line.mate)) {
    const mate = perspective && perspective !== fen.split(' ')[1] ? -line.mate : line.mate;
    notes.push(mate > 0 ? 'devamında ' + mate + ' hamlede mat var' : 'devamında karşı taraf ' + Math.abs(mate) + ' hamlede mat ediyor');
  } else {
    // Measure material after the line settles: stop before a pending recapture.
    // A capture on the last shown ply may still be answered; count before it.
    const settled = steps.length > 1 && steps.at(-1).move.captured ? steps.length - 1 : steps.length;
    const chess = new Chess(steps[settled - 1].fen);
    const delta = material(chess, mover) - start;
    if (delta >= 1) notes.push(settled + ' yarım hamle içinde ' + delta + ' puanlık materyal kazanıyor');
    else if (delta <= -1) notes.push(settled + ' yarım hamle içinde ' + Math.abs(delta) + ' puanlık materyal veriyor');
    const reply = steps[1];
    if (reply && !first.captured && !first.san.includes('+') && delta === 0) {
      notes.push('karşı tarafın en iyi cevabı ' + reply.san);
    }
    const sign = perspective && perspective !== fen.split(' ')[1] ? -1 : 1;
    if (Number.isFinite(line.cp)) notes.push(standing(sign * line.cp, mine));
  }
  return notes.join(', ');
}

function standing(cp, mine = true) {
  const [me, them] = mine ? ['sende', 'rakipte'] : ['rakipte', 'sende'];
  if (cp >= 250) return 'kazanç seviyesinde üstünlük ' + me;
  if (cp >= 100) return 'belirgin üstünlük ' + me;
  if (cp >= 40) return 'küçük bir üstünlük ' + me;
  if (cp > -40) return 'konum dengede kalıyor';
  if (cp > -100) return 'küçük bir üstünlük ' + them;
  return 'belirgin üstünlük ' + them;
}

function makeSvg(name, attrs) {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

function center(square, flip) {
  const file = FILES.indexOf(square[0]);
  const rank = Number(square[1]) - 1;
  return { x: 5 + 10 * (flip ? 7 - file : file), y: 5 + 10 * (flip ? rank : 7 - rank) };
}

function knightJump(from, to) {
  const x = Math.abs(FILES.indexOf(from[0]) - FILES.indexOf(to[0]));
  const y = Math.abs(Number(from[1]) - Number(to[1]));
  return x * y === 2;
}

function arrowShape(from, to, flip, color, { dashed = false, width = 1.65, opacity = .86 } = {}) {
  const a = center(from, flip);
  const b = center(to, flip);
  const bend = knightJump(from, to)
    ? (Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? { x: b.x, y: a.y } : { x: a.x, y: b.y })
    : a;
  const dx = b.x - bend.x;
  const dy = b.y - bend.y;
  const distance = Math.hypot(dx, dy) || 1;
  const ux = dx / distance;
  const uy = dy / distance;
  const tip = { x: b.x - 1.1 * ux, y: b.y - 1.1 * uy };
  const neck = { x: tip.x - 3.5 * ux, y: tip.y - 3.5 * uy };
  const wing = 2.3;
  const group = makeSvg('g', { opacity });
  const path = {
    d: `M ${a.x} ${a.y} L ${bend.x} ${bend.y} L ${neck.x} ${neck.y}`,
    fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  };
  if (dashed) path['stroke-dasharray'] = '2.2 1.6';
  group.append(
    makeSvg('path', path),
    makeSvg('polygon', {
      points: `${tip.x},${tip.y} ${neck.x - uy * wing},${neck.y + ux * wing} ${neck.x + uy * wing},${neck.y - ux * wing}`,
      fill: color,
    }),
  );
  return group;
}

export function mountMistakePractice(root, { getData, positionFor, createSearch }) {
  const find = name => root.querySelector('[data-puzzle-' + name + ']');
  const ui = Object.fromEntries([
    'turn', 'context', 'title', 'desc', 'next', 'content', 'empty', 'board', 'flip', 'promotion',
    'start', 'back', 'forward', 'end', 'step', 'clear', 'form', 'move', 'check', 'hint', 'reveal',
    'retry', 'cancel', 'status', 'analysis', 'lines', 'compare', 'score',
  ].map(name => [name, find(name)]));

  let pool = null;
  let remaining = [];
  let puzzle = null;
  let lastKey = null;
  let flip = false;
  let mode = 'solve';           // solve | review
  let shown = { steps: [], cursor: 0, color: COLORS.best };
  let rootEval = null;          // { lines }
  let moveEvals = new Map();    // uci -> line from searchmoves
  let selected = null;
  let pendingPromotion = null;
  let drag = null;
  let rightStart = null;
  let marks = { squares: new Set(), arrows: [] };
  let hintLevel = 0;
  let attempts = 0;
  let search = null;
  let revision = 0;

  // ---------- progress kept in this browser ----------
  const storageKey = () => 'chess-coach-puzzles:' + String(getData()?.username || '').toLowerCase();
  function loadProgress() {
    try { return JSON.parse(localStorage.getItem(storageKey()) || '{}') || {}; } catch { return {}; }
  }
  function saveResult(result) {
    if (!puzzle) return;
    const progress = loadProgress();
    const previous = progress[puzzle.key];
    if (previous && previous.result === 'solved') return;
    progress[puzzle.key] = { result, attempts, hints: hintLevel, date: new Date().toISOString().slice(0, 10) };
    try { localStorage.setItem(storageKey(), JSON.stringify(progress)); } catch { /* Session-only progress. */ }
    renderScore();
  }
  function renderScore() {
    const entries = Object.values(loadProgress());
    if (!entries.length) { ui.score.textContent = ''; return; }
    const solved = entries.filter(item => item.result === 'solved');
    const clean = solved.filter(item => item.attempts === 1 && !item.hints).length;
    ui.score.textContent = 'Bu tarayıcıda ' + entries.length + ' bulmaca denendi · ' + solved.length
      + ' çözüldü · ' + clean + ' tanesi ipucusuz ilk denemede.';
  }

  // ---------- engine ----------
  function stopSearch() {
    revision++;
    const running = search;
    search = null;
    running?.cancel();
  }

  async function runSearch(position, options) {
    const token = revision;
    search = createSearch(position, options);
    setControls();
    try {
      const result = await search.promise;
      if (token !== revision) throw new DOMException('stale', 'AbortError');
      return result;
    } finally {
      if (token === revision) { search = null; setControls(); }
    }
  }

  async function ensureRootEval() {
    if (rootEval) return rootEval;
    status('Stockfish konumu inceliyor…');
    const result = await runSearch(puzzle.position, { depth: ROOT_DEPTH, multiPv: 3 });
    const lines = (result.lines || []).filter(line => replay(puzzle.position.fen, line.pv, 1).length);
    if (!lines.length) throw new Error('Motor geçerli bir hamle döndürmedi.');
    rootEval = { lines };
    return rootEval;
  }

  async function evalMove(uci) {
    const known = rootEval?.lines.find(line => line.pv[0] === uci);
    if (known) return known;
    if (moveEvals.has(uci)) return moveEvals.get(uci);
    const result = await runSearch(puzzle.position, { depth: MOVE_DEPTH, multiPv: 1, searchMove: uci });
    const line = result.lines?.find(item => item.pv[0] === uci) || null;
    moveEvals.set(uci, line);
    return line;
  }

  // ---------- drawing ----------
  function currentFen() {
    return shown.cursor ? shown.steps[shown.cursor - 1].fen : puzzle.position.fen;
  }

  function legalMoves() {
    if (!puzzle || mode !== 'solve' || shown.cursor !== 0 || search) return [];
    return new Chess(puzzle.position.fen).moves({ verbose: true });
  }

  function draw() {
    if (!puzzle) return;
    const fen = currentFen();
    const chess = new Chess(fen);
    const board = chess.board();
    const last = shown.cursor ? shown.steps[shown.cursor - 1].move : null;
    const moves = legalMoves();
    const targets = new Set(moves.filter(move => move.from === selected).map(move => move.to));
    const cells = document.createDocumentFragment();
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const r = flip ? 7 - row : row;
        const c = flip ? 7 - col : col;
        const square = FILES[c] + (8 - r);
        const cell = document.createElement('div');
        cell.className = 'square' + ((row + col) % 2 ? ' dark' : '');
        cell.dataset.square = square;
        if (last && (last.from === square || last.to === square)) cell.classList.add('last');
        if (square === selected) cell.classList.add('is-puzzle-selected');
        if (targets.has(square)) cell.classList.add('is-target');
        const piece = board[r][c];
        if (piece && !(drag?.moved && drag.from === square)) {
          const img = document.createElement('img');
          img.src = 'assets/' + piece.color + piece.type + '.png';
          img.alt = (piece.color === 'w' ? 'Beyaz ' : 'Siyah ') + PIECE[piece.type];
          img.draggable = false;
          cell.append(img);
        }
        if (row === 7) cell.append(Object.assign(document.createElement('span'), { className: 'coord file', textContent: FILES[c] }));
        if (col === 0) cell.append(Object.assign(document.createElement('span'), { className: 'coord rank', textContent: String(8 - r) }));
        cells.append(cell);
      }
    }
    const layer = makeSvg('svg', { class: 'board-arrow-layer', viewBox: '0 0 80 80', 'aria-hidden': 'true', focusable: 'false' });
    // Engine continuation: the next move of the shown line as a hint arrow.
    const next = shown.steps[shown.cursor];
    if (next && mode !== 'solve') {
      const replyColor = shown.cursor % 2 === 1 && shown.color === COLORS.user ? COLORS.reply : shown.color;
      layer.append(arrowShape(next.move.from, next.move.to, flip, replyColor, { dashed: true, opacity: .8 }));
    }
    if (hintLevel > 0 && rootEval && mode === 'solve' && shown.cursor === 0) {
      const from = rootEval.lines[0].pv[0].slice(0, 2);
      const c = center(from, flip);
      layer.append(makeSvg('circle', { cx: c.x, cy: c.y, r: 4.3, fill: 'none', stroke: COLORS.best, 'stroke-width': .9, 'stroke-dasharray': '1.5 1' }));
    }
    for (const square of marks.squares) {
      const c = center(square, flip);
      layer.append(makeSvg('circle', { cx: c.x, cy: c.y, r: 4.2, fill: 'none', stroke: COLORS.user, 'stroke-width': .9, opacity: .95 }));
    }
    for (const { from, to } of marks.arrows) layer.append(arrowShape(from, to, flip, COLORS.user, { opacity: .9 }));
    if (rightStart?.over && rightStart.over !== rightStart.from) {
      layer.append(arrowShape(rightStart.from, rightStart.over, flip, COLORS.user, { opacity: .5 }));
    }
    ui.board.replaceChildren(cells, layer);
    const side = chess.turn() === 'w' ? 'Beyaz' : 'Siyah';
    ui.board.setAttribute('aria-label', 'Bulmaca tahtası. Sıra ' + side + ' tarafında.');
    ui.board.dataset.active = String(moves.length > 0);

    ui.step.textContent = shown.steps.length
      ? (shown.cursor ? lineText(puzzle.position.fen, shown.steps.slice(0, shown.cursor)).split(' ').slice(-1)[0] : 'Başlangıç')
        + ' · ' + shown.cursor + ' / ' + shown.steps.length
      : 'Başlangıç konumu';
    ui.start.disabled = ui.back.disabled = shown.cursor === 0;
    ui.forward.disabled = ui.end.disabled = shown.cursor >= shown.steps.length;
    ui.clear.disabled = !marks.squares.size && !marks.arrows.length;
  }

  function squareAt(x, y) {
    const rect = ui.board.getBoundingClientRect();
    const col = Math.floor(8 * (x - rect.left) / rect.width);
    const row = Math.floor(8 * (y - rect.top) / rect.height);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return FILES[flip ? 7 - col : col] + (flip ? row + 1 : 8 - row);
  }

  // ---------- state helpers ----------
  function status(text = '', tone = '') {
    ui.status.textContent = text;
    ui.status.dataset.tone = tone;
  }

  function setControls() {
    const busy = Boolean(search);
    const solving = Boolean(puzzle) && mode === 'solve';
    ui.move.disabled = ui.check.disabled = busy || !solving || shown.cursor !== 0;
    ui.hint.disabled = busy || !solving || hintLevel >= 2;
    ui.reveal.disabled = busy || !puzzle || mode === 'review';
    ui.retry.hidden = !(puzzle && (mode === 'review' || shown.cursor > 0));
    ui.retry.disabled = busy;
    ui.cancel.hidden = !busy;
  }

  function showLine(steps, cursor, color) {
    shown = { steps, cursor, color };
    selected = null;
    draw();
    setControls();
  }

  function backToStart() {
    stopSearch();
    mode = 'solve';
    showLine([], 0, COLORS.best);
    ui.analysis.hidden = true;
    status('Sıra sende. Hamleni tahtada yap.');
  }

  function openPuzzle() {
    stopSearch();
    const data = getData();
    pool ??= candidateMoves(data).flatMap(entry => {
      try {
        const position = positionFor(entry.game, entry.index);
        const ownTurn = entry.game.color === 'white' ? 'w' : 'b';
        if (position.fen.split(' ')[1] !== ownTurn) return [];
        return new Chess(position.fen).moves().length ? [{ ...entry, position }] : [];
      } catch {
        // The archive remains usable when a legacy position cannot be replayed.
        return [];
      }
    });
    if (!remaining.length) {
      const progress = loadProgress();
      // Unsolved positions come first, solved ones are repeated later.
      const fresh = shuffle(pool.filter(item => progress[item.key]?.result !== 'solved'));
      const done = shuffle(pool.filter(item => progress[item.key]?.result === 'solved'));
      remaining = [...done, ...fresh];
      if (remaining.length > 1 && remaining.at(-1).key === lastKey) {
        [remaining[0], remaining[remaining.length - 1]] = [remaining[remaining.length - 1], remaining[0]];
      }
    }
    puzzle = remaining.pop() ?? null;
    rootEval = null;
    moveEvals = new Map();
    marks = { squares: new Set(), arrows: [] };
    hintLevel = 0;
    attempts = 0;
    pendingPromotion = null;
    ui.promotion.hidden = true;
    ui.move.value = '';
    ui.content.hidden = !puzzle;
    ui.empty.hidden = Boolean(puzzle);
    if (!puzzle) {
      ui.empty.textContent = 'Bu rapordaki mağlubiyetlerde yeniden oynatılabilen hata konumu bulunamadı.';
      setControls();
      return;
    }
    lastKey = puzzle.key;
    flip = puzzle.game.color === 'black';
    const fields = puzzle.position.fen.split(' ');
    const { game, index } = puzzle;
    const side = fields[1] === 'w' ? 'Beyaz' : 'Siyah';
    ui.turn.textContent = side + ' oynar · ' + fields[5] + '. hamle';
    ui.context.textContent = (game.opponent ? 'Rakip ' + game.opponent : 'Maç') + (game.date ? ' · ' + game.date : '');
    ui.title.textContent = game.frames[index][3] === 'blunder' ? 'Büyük hatanın yerine en iyisini bul' : 'Hatanın yerine daha iyisini bul';
    ui.desc.textContent = 'Bu konumda maçta zorlandın. ' + side + ' taşlarla en güçlü devamı bul. '
      + (game.opening ? 'Açılış: ' + game.opening + '.' : '');
    ui.next.textContent = 'Sonraki bulmaca';
    backToStart();
    renderScore();
  }

  // ---------- judging ----------
  async function submit(move) {
    if (!puzzle || search || mode !== 'solve') return;
    attempts++;
    const rootFen = puzzle.position.fen;
    showLine(replay(rootFen, [uciOf(move)], 1), 1, COLORS.user);
    try {
      const { lines } = await ensureRootEval();
      const best = lines[0];
      const uci = uciOf(move);
      if (uci === best.pv[0]) {
        mode = 'review';
        saveResult('solved');
        status('Doğru! ' + move.san + ' Stockfish’in ilk tercihi. ' + capitalize(explain(rootFen, best)) + '.', 'good');
        showLine(replay(rootFen, best.pv), 1, COLORS.best);
        renderAnalysis(uci);
        return;
      }
      status(move.san + ' için rakibin cevabı hesaplanıyor…');
      const line = await evalMove(uci);
      if (!line) throw new Error('Motor bu hamle için devam yolu döndürmedi.');
      const loss = scoreValue(best) - scoreValue(line);
      const steps = replay(rootFen, line.pv);
      if (loss <= CLOSE_CP) {
        mode = 'review';
        saveResult('solved');
        status(move.san + ' de iyi bir hamle. Motorun ilk tercihi ' + sanOf(best) + ', aradaki fark yalnızca '
          + pawnText(Math.max(loss, 0)) + ' piyon. Bu konumda ikisi de çalışır.', 'good');
        showLine(steps, 1, COLORS.user);
        renderAnalysis(uci);
        return;
      }
      // Wrong: play the opponent's strongest reply on the board.
      const reply = steps[1];
      const replyText = reply
        ? 'Rakibin en güçlü cevabı ' + moveLabel(rootFen, 1, reply.san) + '. '
          + capitalize(explain(steps[0].fen, { pv: line.pv.slice(1), cp: -line.cp, mate: line.mate == null ? null : -line.mate }, { mine: false }))
          + '. '
        : '';
      const now = Number.isInteger(line.mate) ? scoreText(line) : 'değerlendirme ' + scoreText(line);
      status(move.san + ' yeterli değil. ' + replyText + 'Bu hamleyle ' + now + ', en iyi devamda '
        + (Number.isInteger(best.mate) ? scoreText(best) : scoreText(best) + ' olurdu') + '. Geri alıp tekrar dene.', 'problem');
      mode = 'tried';
      ui.analysis.hidden = true;
      showLine(steps, Math.min(2, steps.length), COLORS.user);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      status((error?.message || 'Analiz tamamlanamadı.') + ' Tekrar deneyebilirsin.', 'problem');
      backToStartQuiet();
    }
  }

  function backToStartQuiet() {
    mode = 'solve';
    showLine([], 0, COLORS.best);
  }

  function sanOf(line) {
    return replay(puzzle.position.fen, line.pv, 1)[0]?.san || line.pv[0];
  }

  function capitalize(text) {
    return text ? text[0].toLocaleUpperCase('tr-TR') + text.slice(1) : text;
  }

  async function reveal() {
    if (!puzzle || search) return;
    try {
      await ensureRootEval();
      mode = 'review';
      saveResult('revealed');
      const best = rootEval.lines[0];
      status('Çözüm: ' + sanOf(best) + '. ' + capitalize(explain(puzzle.position.fen, best)) + '.');
      showLine(replay(puzzle.position.fen, best.pv), 0, COLORS.best);
      renderAnalysis(null);
    } catch (error) {
      if (error?.name !== 'AbortError') status('Analiz tamamlanamadı. Tekrar deneyebilirsin.', 'problem');
    }
  }

  async function hint() {
    if (!puzzle || search || mode !== 'solve') return;
    try {
      await ensureRootEval();
      hintLevel = Math.min(2, hintLevel + 1);
      const best = rootEval.lines[0];
      const first = replay(puzzle.position.fen, best.pv, 1)[0].move;
      if (hintLevel === 1) {
        status('İpucu: hamle ' + first.from + ' karesindeki ' + PIECE[first.piece] + ' ile yapılıyor.');
      } else {
        status('İkinci ipucu: ilk hamle ' + explain(puzzle.position.fen, { pv: [best.pv[0]] }) + '. '
          + (Number.isInteger(best.mate) ? 'Devamında mat arıyorsun.' : 'Rakibin cevabını da hesapla.'));
      }
      draw();
      setControls();
    } catch (error) {
      if (error?.name !== 'AbortError') status('Analiz tamamlanamadı. Tekrar deneyebilirsin.', 'problem');
    }
  }

  // Engine reasoning: candidate lines, the user's move and the game move.
  async function renderAnalysis(userUci) {
    ui.analysis.hidden = false;
    const rootFen = puzzle.position.fen;
    const { lines } = rootEval;
    const rows = lines.map((line, i) => analysisRow(
      i === 0 ? 'Motorun önerisi' : i + 1 + '. aday', line, i === 0 ? COLORS.best : COLORS.alt,
    ));
    ui.lines.replaceChildren(...rows);
    const notes = [];
    if (lines[1]) {
      const gap = scoreValue(lines[0]) - scoreValue(lines[1]);
      notes.push(gap <= CLOSE_CP
        ? 'İlk iki aday arasındaki fark ' + pawnText(gap) + ' piyon. Motor bu derinlikte kesin bir ayrım görmüyor, ikisi de oynanabilir.'
        : sanOf(lines[0]) + ', ikinci adaydan ' + pawnText(gap) + ' piyon daha iyi. Fark net.');
    }
    ui.compare.textContent = notes.join(' ');
    const extra = [];
    const gameUci = puzzle.game.frames[puzzle.index][2];
    try {
      if (userUci && !lines.some(line => line.pv[0] === userUci)) {
        const line = await evalMove(userUci);
        if (line) extra.push(analysisRow('Senin hamlen', line, COLORS.user));
      }
      if (gameUci && gameUci !== userUci) {
        const line = await evalMove(gameUci);
        if (line) extra.push(analysisRow('Maçta oynadığın', line, COLORS.played));
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
    ui.lines.append(...extra);
  }

  function analysisRow(label, line, color) {
    const rootFen = puzzle.position.fen;
    const steps = replay(rootFen, line.pv, 8);
    const item = document.createElement('li');
    item.style.setProperty('--line-color', color);
    const head = document.createElement('div');
    head.className = 'puzzle-line-head';
    head.append(
      Object.assign(document.createElement('strong'), { textContent: label }),
      Object.assign(document.createElement('span'), { className: 'puzzle-score', textContent: scoreText(line) }),
    );
    const moves = document.createElement('p');
    moves.className = 'puzzle-line-moves';
    moves.textContent = lineText(rootFen, steps);
    const why = document.createElement('p');
    why.className = 'puzzle-line-why';
    why.textContent = capitalize(explain(rootFen, line)) + '.';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'small-btn';
    play.textContent = 'Tahtada oynat';
    play.addEventListener('click', () => {
      mode = 'review';
      showLine(steps, 1, color);
      ui.forward.focus();
    });
    item.append(head, moves, why, play);
    return item;
  }

  // ---------- input ----------
  function tryMove(from, to) {
    const options = legalMoves().filter(move => move.from === from && move.to === to);
    if (!options.length) return false;
    if (options.length > 1) {
      pendingPromotion = options;
      ui.promotion.replaceChildren(...options.map(move => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'small-btn';
        button.textContent = PIECE[move.promotion];
        button.addEventListener('click', () => {
          ui.promotion.hidden = true;
          pendingPromotion = null;
          submit(move);
        });
        return button;
      }));
      ui.promotion.hidden = false;
      ui.promotion.querySelector('button')?.focus();
      return true;
    }
    selected = null;
    submit(options[0]);
    return true;
  }

  ui.board.addEventListener('contextmenu', event => event.preventDefault());
  ui.board.addEventListener('pointerdown', event => {
    if (!puzzle) return;
    const square = squareAt(event.clientX, event.clientY);
    if (!square) return;
    if (event.button === 2) {
      event.preventDefault();
      rightStart = { from: square, over: square, id: event.pointerId };
      ui.board.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) return;
    if (pendingPromotion) return;
    const moves = legalMoves();
    if (!moves.length) return;
    if (selected && selected !== square && tryMove(selected, square)) return;
    if (moves.some(move => move.from === square)) {
      event.preventDefault();
      selected = square;
      const img = event.target.closest('.square')?.querySelector('img');
      drag = { from: square, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, src: img?.src };
      ui.board.setPointerCapture(event.pointerId);
    } else {
      selected = null;
      if (marks.squares.size || marks.arrows.length) marks = { squares: new Set(), arrows: [] };
    }
    draw();
  });
  ui.board.addEventListener('pointermove', event => {
    if (rightStart?.id === event.pointerId) {
      const over = squareAt(event.clientX, event.clientY);
      if (over && over !== rightStart.over) { rightStart.over = over; draw(); }
      return;
    }
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) {
      drag.moved = true;
      const ghost = document.createElement('img');
      ghost.src = drag.src;
      ghost.className = 'puzzle-ghost';
      ghost.alt = '';
      const size = ui.board.getBoundingClientRect().width / 8;
      ghost.style.width = ghost.style.height = size + 'px';
      document.body.append(ghost);
      drag.ghost = ghost;
      draw();
    }
    if (drag.ghost) {
      const size = parseFloat(drag.ghost.style.width);
      drag.ghost.style.transform = `translate(${event.clientX - size / 2}px, ${event.clientY - size / 2}px)`;
    }
  });
  function endPointer(event, cancelled = false) {
    if (rightStart?.id === event.pointerId) {
      const { from } = rightStart;
      const to = cancelled ? null : squareAt(event.clientX, event.clientY);
      rightStart = null;
      if (to === from) {
        if (marks.squares.has(from)) marks.squares.delete(from); else marks.squares.add(from);
      } else if (to) {
        const index = marks.arrows.findIndex(arrow => arrow.from === from && arrow.to === to);
        if (index >= 0) marks.arrows.splice(index, 1); else marks.arrows.push({ from, to });
      }
      draw();
      return;
    }
    if (drag?.id !== event.pointerId) return;
    const current = drag;
    drag = null;
    current.ghost?.remove();
    const to = cancelled ? null : squareAt(event.clientX, event.clientY);
    if (current.moved && to && to !== current.from && tryMove(current.from, to)) return;
    if (current.moved) selected = null;
    draw();
  }
  ui.board.addEventListener('pointerup', event => endPointer(event));
  ui.board.addEventListener('pointercancel', event => endPointer(event, true));

  ui.form.addEventListener('submit', event => {
    event.preventDefault();
    const entry = ui.move.value.trim();
    const move = legalMoves().find(item => uciOf(item) === entry.toLowerCase() || sanKey(item.san) === sanKey(entry));
    if (!move) {
      status('Bu konumda yasal bir hamle gir. Örneğin Nf3 veya g1f3 biçimini kullan.', 'problem');
      ui.move.focus();
      return;
    }
    ui.move.value = '';
    submit(move);
  });

  const stepTo = cursor => {
    if (!puzzle) return;
    shown.cursor = Math.max(0, Math.min(shown.steps.length, cursor));
    draw();
    setControls();
  };
  ui.start.addEventListener('click', () => stepTo(0));
  ui.back.addEventListener('click', () => stepTo(shown.cursor - 1));
  ui.forward.addEventListener('click', () => stepTo(shown.cursor + 1));
  ui.end.addEventListener('click', () => stepTo(shown.steps.length));
  ui.board.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); stepTo(shown.cursor - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); stepTo(shown.cursor + 1); }
  });
  ui.flip.addEventListener('click', () => { flip = !flip; draw(); });
  ui.clear.addEventListener('click', () => { marks = { squares: new Set(), arrows: [] }; draw(); });
  ui.next.addEventListener('click', openPuzzle);
  ui.reveal.addEventListener('click', reveal);
  ui.hint.addEventListener('click', hint);
  ui.retry.addEventListener('click', () => { backToStart(); ui.board.focus(); });
  ui.cancel.addEventListener('click', () => {
    stopSearch();
    setControls();
    status('Analiz durduruldu.');
    if (mode === 'solve') backToStartQuiet();
  });

  return {
    open() { if (!puzzle) openPuzzle(); },
    reset() {
      stopSearch();
      drag?.ghost?.remove();
      drag = null;
      pool = null;
      remaining = [];
      puzzle = null;
      lastKey = null;
      rootEval = null;
      ui.board.replaceChildren();
      ui.content.hidden = true;
      ui.empty.hidden = true;
      ui.analysis.hidden = true;
      status();
      setControls();
    },
    pause() { stopSearch(); setControls(); },
  };
}
