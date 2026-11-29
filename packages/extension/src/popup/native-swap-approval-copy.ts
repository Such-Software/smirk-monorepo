import type {NativeChainPair} from '@smirk/core';
import type {FollowerEconomicAction} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';

type ApprovalAction = FollowerEconomicAction | 'sign-deposit' | 'send-deposit' | 'check-deposit-outcome';

export function swapApprovalDescription(action: ApprovalAction, pair: Readonly<NativeChainPair>): string {
 const privacy = pair.privacy.toUpperCase(), utxo = pair.utxo.toUpperCase();
 switch (action) {
  case 'sign-deposit': return `Sign the ${privacy} swap deposit on this device. Broadcasting the signed deposit requires a separate approval.`;
  case 'send-deposit': return `Send the signed deposit to the ${privacy} network. Once accepted, it locks your ${privacy} for this swap and spends the transaction fee.`;
  case 'check-deposit-outcome': return `Look up the existing ${privacy} deposit. This check will not submit it again.`;
  case 'observe-deposit': return `Check the existing ${privacy} deposit on the selected backend.`;
  case 'prepare-claim': return `Verify the peer’s release and prepare the ${utxo} claim. The claim stays on this device until broadcast.`;
  case 'prepare-swipe': return `Check the timelock and prepare the ${utxo} recovery transaction. It stays on this device until broadcast.`;
  case 'prepare-refund': return `Verify the timelock and retain the original ${utxo} refund transaction for a separate broadcast.`;
  case 'prepare-sweep': return `Prepare the ${privacy} recovery transaction for signing. This step does not broadcast it.`;
  case 'sign-sweep': return `Sign the ${privacy} recovery transaction on this device. Broadcasting it requires a separate approval.`;
  case 'dispatch-claim': return `Submit the signed claim to the ${utxo} network to collect the swap payment. The wallet tracks confirmation separately.`;
  case 'dispatch-refund': return `Submit the original refund transaction to the ${utxo} network to start the refund. The wallet tracks confirmation separately.`;
  case 'dispatch-swipe': return `Submit the signed recovery transaction to the ${utxo} network to spend the timelocked refund output.`;
  case 'dispatch-wow-sweep': return `Submit the signed recovery transaction to the ${privacy} network to return the deposit to its recorded destination.`;
  case 'retry-claim':
  case 'retry-swipe':
  case 'retry-refund':
  case 'retry-wow-sweep': return `Submit the same signed transaction again to the ${action==='retry-wow-sweep'?privacy:utxo} network. An earlier submission may already have reached the network.`;
 }
}
