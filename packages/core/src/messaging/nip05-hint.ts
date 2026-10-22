export function normalizeDmNip05(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 254) return undefined;
  // Reject URL syntax, ports, credentials, control characters and ambiguous names.
  if (!/^[a-z0-9_.-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value)) return undefined;
  return value.toLowerCase();
}
