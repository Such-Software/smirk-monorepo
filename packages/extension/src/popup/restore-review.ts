/** Keep admitted history until new choices pass preflight and durable readback. */
export async function retainReviewedRestoreChoices(effects: {
  assertCurrent(): void;
  preflight(): Promise<unknown>;
  persist(): Promise<void>;
  retirePrevious(): void;
}): Promise<void> {
  effects.assertCurrent();
  await effects.preflight();
  effects.assertCurrent();
  await effects.persist();
  effects.assertCurrent();
  effects.retirePrevious();
}
