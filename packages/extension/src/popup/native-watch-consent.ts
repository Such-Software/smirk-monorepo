/** The original maker lock is still recoverable. No native watch preparation has started. */
export class TakerWatchReviewPending extends Error {
  constructor() {
    super('Sign in to the selected backend and review swap deposit access to continue.');
  }
}
