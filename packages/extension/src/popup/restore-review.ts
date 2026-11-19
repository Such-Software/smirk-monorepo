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

/** Present backfill progress as status while preserving a distinct failure state. */
export function restoreReviewNotice(error: unknown): { pending: boolean; message: string } {
  const pending = error instanceof Error && Object.getOwnPropertyDescriptor(error, 'code')?.value === 'GRIN_HISTORY_PENDING';
  return { pending, message: error instanceof Error ? error.message : 'Restore review failed.' };
}
