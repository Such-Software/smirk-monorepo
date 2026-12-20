// Node runs each suite in its own process. Only this test uses the closed policy.
process.env.SMIRK_TEST_CLOSED_WOW = '1';
await import('./wow-spend-ledger.test');
export {};
