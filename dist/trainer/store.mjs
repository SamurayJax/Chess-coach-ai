// Training set + event log.
//
// Server mode: GET api/state answered ok. Training and events come from the
// local server; new events are POSTed to api/events. Unsent events wait in
// localStorage (PENDING_KEY) and are retried until the server accepts them.
// Local mode: the training set is read from antrenman.json or
// demo-antrenman.json, and events stay in this browser's localStorage.
const PENDING_KEY = "chess-coach-trainer:pending:v1";
// Events the server refused as invalid (HTTP 400) are kept here instead of
// blocking the queue forever; they are never silently deleted.
const REJECTED_KEY = "chess-coach-trainer:rejected:v1";
const LOCAL_PREFIX = "chess-coach-trainer:events:v1:";
const LOCAL_LIMIT = 5000;
export const INTERVALS = [3, 7, 14, 30];

function readJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const dayStart = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Review state of one item derived from its result events (oldest first). */
export function reviewFrom(results, now = new Date()) {
  let step = -1;
  let due = null;
  for (const result of results) {
    const at = new Date(result.at);
    if (Number.isNaN(at.valueOf())) continue;
    const clean = result.solved === true && result.tries === 1 && result.revealed !== true;
    step = clean ? Math.min(step + 1, INTERVALS.length - 1) : -1;
    // Calendar days, not 24 h steps, so a DST change cannot shift the due day.
    due = new Date(at.getFullYear(), at.getMonth(), at.getDate() + (clean ? INTERVALS[step] : 1)).getTime();
  }
  const last = results.at(-1) || null;
  return {
    count: results.length,
    last,
    step,
    due: due === null ? null : new Date(due),
    isDue: due !== null && dayStart(now) >= due,
    status: !last ? "new" : last.solved ? "solved" : "failed",
  };
}

export function createStore({ fetchImpl = (...args) => fetch(...args) } = {}) {
  let mode = null;
  let state = { training: null, trainingError: null, chat: { enabled: false, label: null }, username: null };
  let serverEvents = [];
  let localUser = null;
  let localEvents = [];
  // Events that could not be written to localStorage live only in this tab.
  const unsaved = new Map();
  const readPending = () => {
    const stored = readJson(PENDING_KEY, []);
    const list = Array.isArray(stored) ? stored : [];
    const ids = new Set(list.map((event) => event.id));
    return [...list, ...[...unsaved.values()].filter((event) => !ids.has(event.id))];
  };
  let pending = readPending();
  let sending = false;
  let retryTimer = 0;
  let retryDelay = 3000;
  let lastSendError = null;
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn());

  // Other tabs share PENDING_KEY: always change the stored list, never
  // overwrite it with this tab's copy.
  function mutatePending(fn) {
    pending = fn(readPending());
    const ids = new Set(pending.map((event) => event.id));
    for (const id of unsaved.keys()) if (!ids.has(id)) unsaved.delete(id);
    if (writeJson(PENDING_KEY, pending)) {
      unsaved.clear();
      return true;
    }
    for (const event of pending) unsaved.set(event.id, event);
    return false;
  }

  async function init() {
    try {
      const response = await fetchImpl("api/state", { cache: "no-store", headers: { Accept: "application/json" } });
      const body = response.ok ? await response.json() : null;
      if (body?.ok === true) {
        mode = "server";
        state = {
          training: body.training && typeof body.training === "object" ? body.training : null,
          trainingError: typeof body.trainingError === "string" ? body.trainingError : null,
          chat: { enabled: body.chat?.enabled === true, label: typeof body.chat?.label === "string" ? body.chat.label : null },
          username: typeof body.username === "string" ? body.username : null,
          setupError: typeof body.setupError === "string" ? body.setupError : null,
          eventsError: typeof body.eventsError === "string" ? body.eventsError : null,
        };
        serverEvents = Array.isArray(body.events) ? body.events.filter((e) => e && typeof e === "object") : [];
        flush();
        emit();
        return;
      }
    } catch { /* Static hosting: fall through to local mode. */ }
    mode = "local";
    state = { training: null, trainingError: null, chat: { enabled: false, label: null }, username: null };
    for (const path of ["antrenman.json", "demo-antrenman.json"]) {
      try {
        const response = await fetchImpl(path, { cache: "no-store" });
        if (!response.ok) continue;
        state.training = await response.json();
        state.trainingSource = path;
        break;
      } catch (error) {
        if (error instanceof SyntaxError) state.trainingError = path + " geçerli JSON değil.";
      }
    }
    emit();
  }

  function useUser(username) {
    const key = String(username || "").toLowerCase();
    if (key === localUser) return;
    localUser = key;
    localEvents = key ? readJson(LOCAL_PREFIX + key, []) : [];
    if (!Array.isArray(localEvents)) localEvents = [];
    emit();
  }

  function events() {
    const base = mode === "server" ? serverEvents : localEvents;
    const seen = new Set(base.map((event) => event.id));
    const extra = pending.filter((event) => !seen.has(event.id));
    return extra.length ? [...base, ...extra] : base;
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 120000);
  }

  async function post(batch) {
    const response = await fetchImpl("api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(batch),
    });
    const body = await response.json().catch(() => null);
    return { ok: response.ok && body?.ok === true, status: response.status, error: body?.error || "HTTP " + response.status };
  }

  function accepted(batch) {
    const sent = new Set(batch.map((event) => event.id));
    mutatePending((list) => list.filter((event) => !sent.has(event.id)));
    for (const event of batch) {
      if (!serverEvents.some((known) => known.id === event.id)) serverEvents.push(event);
    }
  }

  async function flush() {
    if (mode !== "server" || sending) return;
    pending = readPending();
    if (!pending.length) return;
    sending = true;
    const batch = pending.slice(0, 100);
    try {
      const answer = await post(batch);
      if (answer.ok) accepted(batch);
      else if (answer.status === 400) {
        // One bad event refuses the whole batch: send one by one and set aside
        // only the events the server refuses individually.
        for (const event of batch) {
          const single = await post([event]);
          if (single.ok) accepted([event]);
          else if (single.status === 400) {
            const rejected = readJson(REJECTED_KEY, []);
            writeJson(REJECTED_KEY, [...(Array.isArray(rejected) ? rejected : []), { event, error: single.error }].slice(-500));
            mutatePending((list) => list.filter((item) => item.id !== event.id));
            console.warn("Sunucu bir olayı reddetti:", single.error);
          } else throw new Error(single.error);
        }
      } else throw new Error(answer.error);
      retryDelay = 3000;
      lastSendError = null;
    } catch (error) {
      lastSendError = error.message;
      scheduleRetry();
    } finally {
      sending = false;
      emit();
      if (pending.length && !lastSendError) flush();
    }
  }

  window.addEventListener("online", () => { retryDelay = 3000; flush(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flush(); });
  window.addEventListener("storage", (event) => {
    if (event.key === PENDING_KEY || event.key === null) {
      pending = readPending();
      emit();
      flush();
    } else if (localUser && event.key === LOCAL_PREFIX + localUser) {
      localEvents = readJson(event.key, []);
      if (!Array.isArray(localEvents)) localEvents = [];
      emit();
    }
  });

  return {
    init,
    useUser,
    mode: () => mode,
    training: () => state.training,
    trainingError: () => state.trainingError,
    setupError: () => state.setupError || null,
    eventsError: () => state.eventsError || null,
    trainingSource: () => state.trainingSource || null,
    chat: () => state.chat,
    serverUsername: () => state.username,
    events,
    pendingCount: () => pending.length,
    lastSendError: () => lastSendError,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Adds v, id and at, stores the event and returns it. */
    record(fields) {
      const event = { v: 1, id: uuid(), at: new Date().toISOString(), ...fields };
      if (mode === "server") {
        if (!mutatePending((list) => [...list, event])) lastSendError = "Tarayıcı belleğine yazılamadı.";

        flush();
      } else {
        // Re-read first so another tab's events are kept too.
        const stored = localUser ? readJson(LOCAL_PREFIX + localUser, []) : localEvents;
        localEvents = [...(Array.isArray(stored) ? stored : localEvents), event].slice(-LOCAL_LIMIT);
        if (localUser) writeJson(LOCAL_PREFIX + localUser, localEvents);
      }

      emit();
      return event;
    },
    results(itemId) {
      return events().filter((event) => event.type === "result" && event.itemId === itemId)
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    },
    review(itemId, now) {
      return reviewFrom(this.results(itemId), now);
    },
    notes(itemId) {
      return events().filter((event) => event.type === "note" && (!itemId || event.itemId === itemId))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    },
  };
}
