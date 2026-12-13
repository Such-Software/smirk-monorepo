import { eth } from '@smirk/wasm';

export const ethTokens = Object.freeze(['USDC','USDT','DAI'] as const);
export type EthToken = typeof ethTokens[number];

type Address = `0x${string}`;

/** Call after wallet WASM initialization. The caller owns and clears the seed. */
export function ethereumAddress(seed: Uint8Array): Address {
  return eth.address(seed);
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    throw Error('Missing or invalid Ethereum quantity.');
  }
  return BigInt(value);
}

export function parseEthereumAccount(value: unknown, address: Address, now = Date.now()) {
  const v = value as Record<string, unknown> | null;
  if (!v || v.chain_id !== 1 || v.address !== address ||
      typeof v.block !== 'number' || !Number.isSafeInteger(v.block) || v.block <= 0 ||
      typeof v.timestamp !== 'number' || !Number.isSafeInteger(v.timestamp) ||
      v.timestamp * 1000 < now - 180000 || v.timestamp * 1000 > now + 30000) {
    throw Error('Ethereum account does not match this wallet or is out of date.');
  }
  const tokens = v.tokens as Record<string, unknown> | undefined;
  function balance(token: EthToken) {
    try { return quantity(tokens?.[token]); } catch { return null; }
  }
  return {
    tokens: {USDC:balance('USDC'), USDT:balance('USDT'), DAI:balance('DAI')},
    address, block: v.block, timestamp: v.timestamp, balance: quantity(v.balance),
    nonce: typeof v.nonce === 'number' && Number.isSafeInteger(v.nonce) && v.nonce >= 0 ? v.nonce : null,
    baseFee: quantity(v.base_fee), priorityFee: v.priority_fee == null ? null : quantity(v.priority_fee),
  };
}

// Prepare a simple transfer for review only. No signature or network effect.
// The caller must obtain a current estimate for the exact sender, recipient and value.
export function reviewEthereumTransfer(account: ReturnType<typeof parseEthereumAccount>,
  to: string, value: bigint, gas: bigint, now = Date.now(), token?: EthToken) {
  const { baseFee, priorityFee, nonce, timestamp } = account;
  if (nonce === null || priorityFee === null || baseFee <= 0n || timestamp * 1000 < now - 60000 ||
      timestamp * 1000 > now + 30000) throw Error('Refresh the Ethereum fee and nonce.');
  return prepare(account, to, value, gas, nonce, baseFee * 2n + priorityFee, priorityFee, token);
}

function prepare(account: ReturnType<typeof parseEthereumAccount>, to: string,
  value: bigint, gas: bigint, nonce: number, maxFeePerGas: bigint, priorityFee: bigint, token?: EthToken) {
  if (value <= 0n || (token === undefined ? gas !== 21000n :
    !ethTokens.includes(token) || gas <= 21000n || gas > 150000n)) throw Error('Invalid Ethereum payment.');
  if (token && (account.tokens[token] ?? -1n) < value) throw Error('Insufficient or unknown token balance.');
  const networkFeeLimit = gas * maxFeePerGas;
  if (networkFeeLimit + (token ? 0n : value) > account.balance) throw Error('Insufficient ETH for amount and fee.');
  const fields = { ...(token ? {token} : {}), chainId: 1, type: 'eip1559', nonce, to, value, gas,
    maxFeePerGas, maxPriorityFeePerGas: priorityFee } as const;
  const reviewed = eth.review(fields);
  const transaction = Object.freeze({ ...fields, to: reviewed.to });
  return Object.freeze({ transaction, networkFeeLimit, from: account.address, unsigned: reviewed.unsigned });
}

// The popup allows the head to advance but never changes approved limits.
export function signApprovedEth(seed: Uint8Array, account: ReturnType<typeof parseEthereumAccount>,
  approved: ReturnType<typeof reviewEthereumTransfer>, now = Date.now()) {
  const tx = approved.transaction;
  if (account.nonce === null || account.baseFee <= 0n || account.baseFee > tx.maxFeePerGas ||
      account.timestamp * 1000 < now - 60000 || account.timestamp * 1000 > now + 30000) throw Error('Refresh the ETH review.');
  const current = prepare(account, tx.to, tx.value, tx.gas, account.nonce, tx.maxFeePerGas, tx.maxPriorityFeePerGas, tx.token);
  if (current.from !== approved.from || current.unsigned !== approved.unsigned ||
      current.networkFeeLimit !== approved.networkFeeLimit) throw Error('Review the ETH transfer again.');
  return eth.sign(seed, current.transaction, current.from, current.unsigned);
}

// Strict offline signer also requires an unchanged fee suggestion.
export function signEthereumTransfer(seed: Uint8Array,
  account: ReturnType<typeof parseEthereumAccount>,
  approved: ReturnType<typeof reviewEthereumTransfer>, now = Date.now()) {
  const { transaction, from, unsigned, networkFeeLimit } = approved;
  const current = reviewEthereumTransfer(account, transaction.to, transaction.value, transaction.gas, now, transaction.token);
  if (from !== current.from || unsigned !== current.unsigned || networkFeeLimit !== current.networkFeeLimit) {
    throw Error('Account, nonce or fee changed. Review the ETH transfer again.');
  }
  return eth.sign(seed, transaction, from, unsigned);
}
