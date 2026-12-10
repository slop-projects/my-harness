// Lets new work (e.g. a Telegram message) wake the daemon instead of waiting out its poll interval.
// A wake that arrives while the daemon is busy is remembered, so the next idle() returns at once.
let wakeUp: (() => void) | undefined;
let pending = false;

export function wake() {
  if (wakeUp) wakeUp();
  else pending = true;
}

export function idle(ms: number): Promise<void> {
  if (pending) { pending = false; return Promise.resolve(); }
  return new Promise((r) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); wakeUp = undefined; r(); }
    wakeUp = done;
  });
}
