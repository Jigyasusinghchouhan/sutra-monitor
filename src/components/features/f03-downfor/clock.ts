// F03: ONE shared clock for every <DownFor /> on the page. A single setInterval runs only while something is
// subscribed: every second while any instance shows < 1 h (seconds move), otherwise every 30 s.

type Listener = () => void;

let now = Date.now();
const fast = new Set<Listener>();   // want a re-render every second
const slow = new Set<Listener>();   // want a re-render every 30 s
let timer: ReturnType<typeof setInterval> | null = null;
let period = 0;
let ticks = 0;

function tick() {
  now = Date.now();
  ticks += 1;
  fast.forEach((l) => l());
  if (period === 30_000 || ticks % 30 === 0) slow.forEach((l) => l());
}

function reschedule() {
  const want = fast.size > 0 ? 1000 : slow.size > 0 ? 30_000 : 0;
  if (want === period) return;
  if (timer !== null) clearInterval(timer);
  timer = null; period = want; ticks = 0;
  if (want > 0) timer = setInterval(tick, want);
}

/** Subscribe a re-render callback at the given cadence; returns the unsubscribe (cleans up the interval when idle). */
export function subscribeClock(listener: Listener, periodMs: 1000 | 30000): () => void {
  const set = periodMs === 1000 ? fast : slow;
  set.add(listener);
  now = Date.now(); // the clock may have been idle: never render a stale "now" after (re)subscribing
  reschedule();
  return () => { set.delete(listener); reschedule(); };
}

/** Current shared time (epoch ms). Stable between ticks, so it is a valid useSyncExternalStore snapshot. */
export function getClockNow(): number { return now; }
