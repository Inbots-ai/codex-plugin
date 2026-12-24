// A clock that only moves when a test moves it, so an hour of waiting takes no time.
export function fakeClock() {
  let now = Date.UTC(2030, 0, 1);
  let timers: { at: number; wake: () => void }[] = [];
  // Lets everything that can run now run.
  const settle = async () => {
    for (let round = 0; round < 10; round++) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    now: () => now,
    sleep: (ms: number) => new Promise<void>((resolve) => timers.push({ at: now + ms, wake: resolve })),
    // The computer sleeps: time passes, and nothing runs.
    jump: (ms: number) => void (now += ms),
    async advance(ms: number) {
      const end = now + ms;
      for (await settle(); ; await settle()) {
        const at = Math.min(...timers.map((timer) => timer.at));
        if (at > end) break;
        now = Math.max(now, at);
        const due = timers.filter((timer) => timer.at === at);
        timers = timers.filter((timer) => timer.at !== at);
        for (const { wake } of due) wake();
      }
      now = end;
    },
  };
}
