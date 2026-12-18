/** Opening this row is local. Only the account screen can request the balance. */
export function EthereumRow({ onOpen, available = true }: { onOpen: () => void; available?: boolean }) {
  return (
    <button type="button" class="smirk-eth-row" data-testid="eth-account-open"
      onClick={onOpen}>
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r="14" fill="#5865b8" />
        <path fill="white" d="M14 3 8 14l6 3.4 6-3.4zM8 15.5 14 25l6-9.5-6 3.6z"/>
        <path fill="#bdc8ff" d="M14 3v14.4l6-3.4zm0 16.1V25l6-9.5z"/>
      </svg>
      <span>Ethereum<small>ETH</small></span>
      <span>{available ? 'Check balance' : 'View account'} ›</span>
    </button>
  );
}
