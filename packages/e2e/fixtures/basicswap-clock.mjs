/** Test clock: synthetic peers stay fixed; live peers share the host wall clock. */
export function createFixtureClock(initial, wallMilliseconds = Date.now) {
  let current = seconds(initial);
  let live = false;
  return {
    set(value) { current = seconds(value); live = false; },
    followWallClock(minimum) { current = seconds(minimum); live = true; },
    now() {
      if (live) current = Math.max(current, seconds(Math.floor(wallMilliseconds() / 1000)));
      return current;
    },
  };
}

function seconds(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Fixture clock requires nonnegative integer seconds.');
  return value;
}
