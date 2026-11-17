/** A user canceled an operation before its protected callback completed. */
const cancellations = new WeakSet<Error>();
export function operationCanceled(message: string): Error {
  const error = new Error(message);
  cancellations.add(error);
  return error;
}
export function isOperationCanceled(error: unknown): boolean {
  return error instanceof Error && cancellations.has(error);
}
