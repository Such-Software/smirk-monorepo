import { MINIMUM_LTC_CASE, need } from './native-p8-live-policy.mjs';

const graphTitle = 'Prepare local swap graph';
const fundTitle = 'Fund P2P swap';
const settlementConsentByAction = Object.freeze({
 'reverse-leader-prepare-settlement': 'Prepare P2P swap',
 'native-settlement-watch': 'Register swap monitoring',
 'native-settlement-backup-prepare': 'Save swap recovery backup',
 'native-settlement-fund': fundTitle,
 'native-settlement-msg4': 'Send swap funding proof',
 'native-settlement-discover-wow': 'Find unverified WOW deposit candidates',
 'native-settlement-observe-wow': 'Check the WOW deposit',
 'native-settlement-msg5': 'Authorize the swap claim',
 'native-recovery-p8-resume': 'Resume saved P2P swap',
 'native-settlement-prepare-sweep': 'Prepare the WOW claim',
 'native-settlement-wow-sweep': 'Send the WOW claim',
 'native-p8-check-recipient': 'Check received WOW',
});

function atoms(display) {
 const match = /^(0|[1-9][0-9]{0,10})(?:\.([0-9]{1,8}))? LTC$/.exec(display);
 need(match, 'p8-minimum-ltc-display');
 return BigInt(match[1]) * 100000000n + BigInt((match[2] ?? '').padEnd(8, '0'));
}

// The final comparison and click run synchronously on the same button in the renderer.
export function readMinimumConsent(button, approval) {
 const dialog = button.closest('[role="dialog"][aria-modal="true"]');
 if (!dialog || !button.isConnected || button.disabled || !button.checkVisibility()
   || document.querySelectorAll('[role="dialog"][aria-modal="true"]').length !== 1) return null;
 const headings = dialog.querySelectorAll('h2');
 if (headings.length !== 1 || !headings[0].checkVisibility()) return null;
 const title = headings[0].innerText, id = button.dataset.testid;
 if (!['protocol-leader-confirm', 'settlement-approve'].includes(id)
   || dialog.getAttribute('aria-label') !== title) return null;
 const field = label => {
   const rows = [...dialog.querySelectorAll('dt')].filter(dt => dt.innerText === label);
   const dd = rows.length === 1 ? rows[0].nextElementSibling : null;
   return dd?.tagName === 'DD' && dd.checkVisibility() ? dd.innerText : null;
 };
 let fields = {id, title};
 if (id === 'protocol-leader-confirm') fields = {...fields, amount:field('Swap amount'), fee:field('Maximum funding fee')};
 else if (title === 'Fund P2P swap') fields = {...fields, amount:field('LTC amount'), fee:field('Funding fee'),
   transaction:field('Funding transaction'), backend:field('Backend')};
 if (approval === undefined) return fields;
 if (window.top !== window || document.visibilityState !== 'visible' || !document.hasFocus()
   || Date.now() >= approval.validUntil || JSON.stringify(fields) !== JSON.stringify(approval.fields)) return false;
 if (approval.metadata) {
   const rows = document.querySelectorAll('[data-testid="native-swap-settlement"]');
   if (rows.length !== 1 || rows[0].getAttribute('data-native-session') !== approval.metadata.session32
      || rows[0].getAttribute('data-native-graph') !== approval.metadata.graphDigest32
      || rows[0].getAttribute('data-native-checkpoint') !== approval.metadata.checkpointDigest32
      || rows[0].getAttribute('data-native-lock-txid') !== approval.metadata.unsignedLockTxid) return false;
 }
 button.click();
 return true;
}

export function minimumConsentOwner(review, {current, verifyFunding, readMetadata, persist}) {
 if (review.case32 !== MINIMUM_LTC_CASE) return null;
 let phase = 'before-graph', fee = null;
 function check() {
   current();
   const now = Date.now();
   need(review.mode === 'run' && review.pairId === 'ltc-wow' && review.wallet === 'alice'
     && review.amounts.utxoAtoms === '100001' && review.amounts.privacyAtoms === '10000100000'
     && review.feeCaps.utxoFundingAtoms === '2500' && review.feeCaps.privacyDepositAtoms === '2000000000'
     && review.feeCaps.privacySweepAtoms === '2000000000'
     && review.createdAt <= now && now < review.validUntil, 'p8-minimum-review');
 }
 check();
 return {
   beginGraph() { check(); need(phase === 'before-graph', 'p8-minimum-graph-stage'); phase = 'graph'; },
   requireGraph() { check(); need(phase === 'graph-confirmed', 'p8-minimum-graph-proof'); },
   beginFunding() { this.requireGraph(); phase = 'fund'; },
   requireFunding() { check(); need(phase === 'fund-confirmed', 'p8-minimum-funding-proof'); },
   async approve(id, handle, action) {
     // A refusal or uncertain click permanently retires this in-memory owner.
     const previous = phase;
     phase = 'refused';
     check();
     need(previous !== 'refused', 'p8-minimum-retired');
     const fields = await handle.evaluate(readMinimumConsent);
     need(fields && fields.id === id, 'p8-minimum-dialog-owner');
     let next = previous, checked = null, metadata = null;
     if (id === 'protocol-leader-confirm') {
       need(action === 'reverse-requester-accept-reverse' && previous === 'graph'
         && fields.title === graphTitle && atoms(fields.amount) === 100001n,
         'p8-minimum-graph-amount');
       fee = atoms(fields.fee);
       need(fee > 0n && fee <= 2500n, 'p8-minimum-graph-fee');
       next = 'graph-confirmed';
     } else {
       need(id === 'settlement-approve' && previous !== 'graph' && Object.hasOwn(settlementConsentByAction, action)
         && settlementConsentByAction[action] === fields.title, 'p8-minimum-unexpected-settlement-consent');
       if (previous === 'fund' || fields.title === fundTitle) {
         need(previous === 'fund' && fields.title === fundTitle, 'p8-minimum-funding-stage');
         const {id:_, ...display} = fields;
         checked = verifyFunding(display, review, await readMetadata());
         need(BigInt(checked.feeAtoms) === fee, 'p8-minimum-funding-fee-changed');
         next = 'fund-confirmed';
       }
     }
     await handle.click({trial:true,timeout:5000});
     check();
     if (checked) {
       metadata = await readMetadata();
       const {id:_, ...display} = fields;
       const fresh = verifyFunding(display, review, metadata);
       need(JSON.stringify(fresh) === JSON.stringify(checked), 'p8-minimum-final-metadata-changed');
       check();
       persist(fresh);
     }
     need(await handle.evaluate(readMinimumConsent,{fields, metadata, validUntil:review.validUntil}) === true,
       'p8-minimum-consent-changed-before-click');
     phase = next;
   },
 };
}
