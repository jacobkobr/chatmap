import type { ChatMessageRecord } from "../shared/types";

// chatgpt's thread is virtualized: only turns near the viewport exist in the
// dom, and older history isn't even part of the scroll range until the top
// is reached and another batch gets prepended. so an unmounted message has
// no position we can compute up front. instead we steer toward it: compare
// the target's turn against the turns currently rendered, jump, let the
// virtualizer render, repeat. each rendered turn is a [data-turn-key] whose
// value is the uuid of the user message that opens it.

const SEEK_MAX_MS = 20000;
const SETTLE_MS = 30;
const HISTORY_WAIT_MS = 5000;
const MIN_TURN_PX = 160;

// opt-in trace for bug reports: localStorage.chatmapDebug = "1"
export function dbg(...args: unknown[]): void {
  try {
    if (localStorage.getItem("chatmapDebug")) console.log("[chatmap]", ...args);
  } catch (_) {
    /* storage blocked */
  }
}

// ordinal of every turn, keyed by its turn key.
export function turnOrdinals(messages: ChatMessageRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of messages) {
    if (m.role === "user" && m.chatgptMsgId && !out.has(m.chatgptMsgId)) {
      out.set(m.chatgptMsgId, out.size);
    }
  }
  return out;
}

// turn key the message lives in: its own uuid for a user message, the
// nearest preceding user message's uuid for an assistant reply.
export function turnKeyFor(
  messages: ChatMessageRecord[],
  msg: ChatMessageRecord
): string | null {
  const idx = messages.findIndex((m) => m.id === msg.id);
  for (let i = idx; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && m.chatgptMsgId) return m.chatgptMsgId;
  }
  return null;
}

export type SeekStep =
  | { kind: "here" }
  | { kind: "up"; px: number }
  | { kind: "down"; px: number }
  | { kind: "lost" };

// decide the next move from the rendered turn ordinals. distance is the
// turn gap times the average rendered turn height — rough, but every step
// re-measures, so it converges even when turn heights vary 10x.
export function planSeek(
  target: number,
  rendered: number[],
  avgTurnPx: number
): SeekStep {
  if (rendered.length === 0) return { kind: "lost" };
  if (rendered.includes(target)) return { kind: "here" };
  const min = Math.min(...rendered);
  const max = Math.max(...rendered);
  const px = Math.max(avgTurnPx, MIN_TURN_PX);
  if (target < min) return { kind: "up", px: (min - target) * px };
  if (target > max) return { kind: "down", px: (target - max) * px };
  return { kind: "lost" };
}

interface SeekOptions {
  container: HTMLElement;
  targetKey: string;
  targetOrdinal: number;
  ordinals: Map<string, number>;
  resolve: () => HTMLElement | null;
  onFound: () => void;
  onGiveUp: (reason: string) => void;
  // true while we're parked at the top waiting on chatgpt to page in
  // older history — the slow part, worth telling the user about.
  onLoadingHistory?: (loading: boolean) => void;
}

export function seekVirtualized(o: SeekOptions): () => void {
  const { container } = o;
  const deadline = Date.now() + SEEK_MAX_MS;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastDir: "up" | "down" | null = null;
  let damp = 1;
  let historyFrom = -1;
  let historyUntil = 0;
  let hereTries = 0;
  let loading = false;
  const setLoading = (v: boolean) => {
    if (v === loading) return;
    loading = v;
    o.onLoadingHistory?.(v);
  };

  // real user gestures win over the seek, same as the scroll tween
  const onUser = () => stop();
  const onKey = (e: KeyboardEvent) => {
    if (/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(e.key)) stop();
  };
  window.addEventListener("wheel", onUser, { passive: true });
  window.addEventListener("touchstart", onUser, { passive: true });
  container.addEventListener("pointerdown", onUser, { passive: true });
  document.addEventListener("keydown", onKey);

  function cleanup() {
    if (timer) clearTimeout(timer);
    window.removeEventListener("wheel", onUser);
    window.removeEventListener("touchstart", onUser);
    container.removeEventListener("pointerdown", onUser);
    document.removeEventListener("keydown", onKey);
  }
  function stop() {
    cancelled = true;
    cleanup();
    setLoading(false);
  }
  function finish(found: boolean, reason = "") {
    cleanup();
    setLoading(false);
    if (cancelled) return;
    cancelled = true;
    if (found) o.onFound();
    else o.onGiveUp(reason);
  }
  const later = () => {
    timer = setTimeout(step, SETTLE_MS);
  };

  function step() {
    if (cancelled) return;
    if (o.resolve()) return finish(true);
    if (Date.now() > deadline) return finish(false, "timeout");

    // waiting on chatgpt to prepend the next batch of older history
    if (historyFrom >= 0) {
      if (container.scrollHeight > historyFrom) {
        dbg("seek: history batch landed", historyFrom, "->", container.scrollHeight);
        historyFrom = -1;
      } else if (Date.now() > historyUntil) {
        return finish(false, "no more history");
      } else {
        return later();
      }
    }

    const turns = Array.from(
      container.querySelectorAll<HTMLElement>("[data-turn-key]")
    );
    const rendered: number[] = [];
    let heightSum = 0;
    for (const t of turns) {
      const ord = o.ordinals.get(t.getAttribute("data-turn-key") ?? "");
      if (ord === undefined) continue;
      rendered.push(ord);
      heightSum += t.getBoundingClientRect().height;
    }
    const avg = rendered.length ? heightSum / rendered.length : 0;
    const plan = planSeek(o.targetOrdinal, rendered, avg * damp);
    dbg("seek:", plan.kind, "target", o.targetOrdinal, "rendered", rendered, "top", Math.round(container.scrollTop));

    if (plan.kind === "lost") return finish(false, "no rendered turns to steer by");

    if (plan.kind === "here") {
      // the turn is mounted but the message itself didn't resolve yet —
      // give react a few frames, then bring the turn into view and retry.
      const turn = container.querySelector<HTMLElement>(
        `[data-turn-key="${o.targetKey.replace(/"/g, '\\"')}"]`
      );
      if (turn && hereTries++ === 2) turn.scrollIntoView({ block: "start" });
      if (hereTries > 8) return finish(false, "turn mounted but message not found");
      return later();
    }

    if (lastDir && lastDir !== plan.kind) damp *= 0.5;
    lastDir = plan.kind;

    const max = container.scrollHeight - container.clientHeight;
    if (plan.kind === "up") {
      if (container.scrollTop <= 1) {
        historyFrom = container.scrollHeight;
        historyUntil = Date.now() + HISTORY_WAIT_MS;
        setLoading(true);
        return later();
      }
      container.scrollTo({
        top: Math.max(0, container.scrollTop - plan.px),
        behavior: "instant" as ScrollBehavior,
      });
    } else {
      if (container.scrollTop >= max - 1) return finish(false, "hit bottom");
      container.scrollTo({
        top: Math.min(max, container.scrollTop + plan.px),
        behavior: "instant" as ScrollBehavior,
      });
    }
    later();
  }

  step();
  return stop;
}
