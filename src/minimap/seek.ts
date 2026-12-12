// chatgpt and claude virtualize long threads: only messages near the
// viewport exist in the dom, and older history isn't even part of the scroll
// range until the top is reached and another batch gets prepended. so an
// unmounted message has no position we can compute up front. instead we
// steer toward it: compare the target's anchor (a turn or a message, per
// site) with the anchors rendered right now, jump, let the page render,
// repeat.

const SEEK_MAX_MS = 20000;
const SETTLE_MS = 30;
const HISTORY_WAIT_MS = 5000;
const MIN_STEP_PX = 160;

// opt-in trace for bug reports: localStorage.chatmapDebug = "1"
export function dbg(...args: unknown[]): void {
  try {
    if (localStorage.getItem("chatmapDebug")) console.log("[chatmap]", ...args);
  } catch (_) {
    /* storage blocked */
  }
}

// rank of every anchor in conversation order (first appearance wins)
export function anchorRanks(anchorIds: (string | null)[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of anchorIds) if (id && !out.has(id)) out.set(id, out.size);
  return out;
}

export type SeekStep =
  | { kind: "here" }
  | { kind: "up"; px: number }
  | { kind: "down"; px: number }
  | { kind: "lost" };

// decide the next move from the rendered anchor ranks. distance is the gap
// times the average rendered anchor height — rough, but every step
// re-measures, so it converges even when heights vary 10x. the rendered set
// can have a hole (claude keeps the last few messages mounted below the
// window), so steer from the nearest rendered anchor below the target.
export function planSeek(
  target: number,
  rendered: number[],
  avgAnchorPx: number
): SeekStep {
  if (rendered.length === 0) return { kind: "lost" };
  if (rendered.includes(target)) return { kind: "here" };
  const px = Math.max(avgAnchorPx, MIN_STEP_PX);
  let below = -Infinity;
  let above = Infinity;
  for (const r of rendered) {
    if (r < target && r > below) below = r;
    if (r > target && r < above) above = r;
  }
  if (below === -Infinity) return { kind: "up", px: (above - target) * px };
  return { kind: "down", px: (target - below) * px };
}

interface SeekOptions {
  container: HTMLElement;
  targetKey: string;
  targetOrdinal: number;
  ordinals: Map<string, number>;
  anchors: () => { id: string; el: HTMLElement }[];
  resolve: () => HTMLElement | null;
  onFound: () => void;
  onGiveUp: (reason: string) => void;
  // true while we're parked at the top waiting on the site to page in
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

    // waiting on the site to prepend the next batch of older history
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

    const anchors = o.anchors();
    const rendered: number[] = [];
    let heightSum = 0;
    for (const a of anchors) {
      const ord = o.ordinals.get(a.id);
      if (ord === undefined) continue;
      rendered.push(ord);
      heightSum += a.el.getBoundingClientRect().height;
    }
    const avg = rendered.length ? heightSum / rendered.length : 0;
    const plan = planSeek(o.targetOrdinal, rendered, avg * damp);
    dbg("seek:", plan.kind, "target", o.targetOrdinal, "rendered", rendered, "top", Math.round(container.scrollTop));

    if (plan.kind === "lost") return finish(false, "no rendered anchors to steer by");

    if (plan.kind === "here") {
      // the anchor is mounted but the message itself didn't resolve yet —
      // give the page a few frames, then bring the anchor into view and retry.
      const turn = anchors.find((a) => a.id === o.targetKey)?.el;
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
