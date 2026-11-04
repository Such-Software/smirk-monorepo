export function createFixtureClock(initial: number, wallMilliseconds?: () => number): {
  set(value: number): void;
  followWallClock(minimum: number): void;
  now(): number;
};
