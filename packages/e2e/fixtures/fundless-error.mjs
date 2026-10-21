/** Only source-owned fixed reasons cross the otherwise silent child boundary. */
export class FundlessRefusal extends Error {}

export function privateFailureReason(error) {
  if (error instanceof FundlessRefusal) return error.message;
  if (['EPERM', 'EACCES', 'ENOENT', 'EADDRINUSE', 'ENETUNREACH'].includes(error?.code)) {
    return `Private fixture operation refused with ${error.code}; values and subprocess output were withheld.`;
  }
  return 'Private fixture operation failed without a safe diagnostic; values and subprocess output were withheld.';
}
