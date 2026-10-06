/**
 * Coalesces calls to `run`: the first call schedules one run, later calls before it happen are
 * merged into it. Runs are at least `interval` ms apart and aligned to an animation frame, with a
 * timeout fallback because browsers suspend animation frames in hidden or off-screen frames.
 */
export function createThrottle(win: Window, run: () => void, interval: number): () => void {
  const scope = win as Window & typeof globalThis;
  // Captured now: page scripts may replace timers later.
  const now = scope.performance.now.bind(scope.performance);
  const setTimer = scope.setTimeout.bind(scope);
  const clearTimer = scope.clearTimeout.bind(scope);
  const requestFrame = scope.requestAnimationFrame.bind(scope);
  const cancelFrame = scope.cancelAnimationFrame.bind(scope);

  let scheduled = false;
  let timer = 0;
  let frame = 0;
  let last = -Infinity;

  const fire = (): void => {
    clearTimer(timer);
    cancelFrame(frame);
    scheduled = false;
    last = now();
    run();
  };

  return () => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    timer = setTimer(
      () => {
        frame = requestFrame(fire);
        timer = setTimer(fire, interval);
      },
      Math.max(0, last + interval - now()),
    );
  };
}
