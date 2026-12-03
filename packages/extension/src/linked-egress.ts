import { DESKTOP_LINK_KEY } from './desktop-link-state';

// Persistent across worker eviction and browser restarts. Match this extension's
// initiator only, including its worker, wallet pages and offscreen document.
const LINKED_EGRESS_RULE = 34101;

async function setLinkedRule(): Promise<void> {
  const dnr = chrome.declarativeNetRequest;
  if (!dnr) throw new Error('This browser cannot isolate linked wallet traffic.');
  const domain = new URL(chrome.runtime.getURL('/')).hostname;
  await dnr.updateDynamicRules({
    removeRuleIds: [LINKED_EGRESS_RULE],
    addRules: [{
      id: LINKED_EGRESS_RULE,
      priority: 1,
      action: { type: 'block' as chrome.declarativeNetRequest.RuleActionType },
      condition: { initiatorDomains: [domain], regexFilter: '^(https?|wss?)://' },
    }],
  });
}

export async function blockLinkedEgress(): Promise<void> {
  await setLinkedRule();
  const ack = await chrome.runtime.sendMessage({ type: 'SYNC_LINKED_SOCKETS' });
  if (ack?.blocked !== true) throw new Error('Could not isolate background relay connections.');
}

export async function allowLocalWalletEgress(): Promise<void> {
  await chrome.declarativeNetRequest?.updateDynamicRules({ removeRuleIds: [LINKED_EGRESS_RULE] });
  await chrome.runtime.sendMessage({ type: 'SYNC_LINKED_SOCKETS' }).catch(() => {});
}

// Upgrades from the initial pairing preview may already have the mode marker.
// A failed validation of that marker still requires isolation.
export async function restoreLinkedEgress(): Promise<void> {
  await navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    if (Object.hasOwn(await chrome.storage.local.get(DESKTOP_LINK_KEY), DESKTOP_LINK_KEY)) {
      await setLinkedRule();
    } else {
      await allowLocalWalletEgress();
    }
  });
}

// The worker's WebSocket handshake may lack a DNR initiator. All extension
// contexts that can create sockets install this class before nostr-tools
// captures the constructor. Browser-origin website sockets remain independent.
export async function readLinkedNetworkBlock(): Promise<boolean> {
  const [rules, mode] = await Promise.all([
    chrome.declarativeNetRequest?.getDynamicRules() ?? [],
    chrome.storage.local.get(DESKTOP_LINK_KEY),
  ]);
  return rules.some(rule => rule.id === LINKED_EGRESS_RULE) || Object.hasOwn(mode, DESKTOP_LINK_KEY);
}
