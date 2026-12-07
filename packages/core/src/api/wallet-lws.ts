/**
 * XMR/WOW wallet API methods (via Light Wallet Server).
 */

import { ApiClient, ApiResponse, BoundedReadOptions } from './client';

/** Untrusted selected-node reports. Native code must parse every source blob. */
export interface WowSourceOutput {
  global_index: number; key: string; commitment: string; transaction: string;
  height: number; unlocked_report: boolean;
}
export interface WowChainEvidence {
  asset?: 'xmr';
  schema_version: 1;
  transaction: string; transaction_blob: string; inclusion_height: number;
  output_indices: number[]; tip_height: number; tip_hash: string;
  blocks: Array<{ height: number; hash: string; blob: string }>;
  outputs: WowSourceOutput[]; ring: WowSourceOutput[];
}
export interface WowEvidenceRequest {
  transaction: string;
  prior_tip_height?: number;
  ring_indices?: number[];
}

/** Private consented watch transport. This acknowledgement is not deposit evidence. */
export interface WowSwapWatchRequest {
  preparation_digest: string;
  address: string;
  joint_view_key: string;
  restore_origin: number;
  restore_pow_nonce?: number;
}

export interface WowSwapWatchAcknowledgement {
  asset?: 'xmr';
  preparation_digest: string;
  address: string;
  restore_origin: number;
  start_height: number;
  scanned_height: number;
  tip_height: number;
  tip_hash: string;
  registration_id?: string;
}

export interface WalletLwsMethods {
  getPrivacyEvidence(asset:'wow'|'xmr',request:WowEvidenceRequest,boundedRead?:BoundedReadOptions):Promise<ApiResponse<WowChainEvidence>>;
  getWowEvidence(
    request: WowEvidenceRequest,
    boundedRead?: BoundedReadOptions,
  ): Promise<ApiResponse<WowChainEvidence>>;
  registerPrivacySwapWatch(asset:'wow'|'xmr',request:WowSwapWatchRequest,boundedRead?:BoundedReadOptions):Promise<ApiResponse<WowSwapWatchAcknowledgement>>;
  registerWowSwapWatch(
    request: WowSwapWatchRequest,
    boundedRead?: BoundedReadOptions,
  ): Promise<ApiResponse<WowSwapWatchAcknowledgement>>;

  getLwsBalance(
    asset: 'xmr' | 'wow',
    address: string,
    viewKey: string,
  ): Promise<
    ApiResponse<{
      total_received: string;
      locked_balance: string;
      pending_balance: string;
      transaction_count: number;
      blockchain_height: number;
      start_height: number;
      scanned_height: number;
      spent_outputs: Array<{
        amount: string;
        key_image: string;
        tx_pub_key: string;
        out_index: number;
        /**
         * Subaddress index of the output BEING SPENT (`(0,0)` = primary
         * address), taken from the spend record itself and NOT from the
         * enclosing transaction (that one is the change index and would be
         * just as wrong).
         *
         * Load-bearing for the balance. The wallet recomputes this output's key
         * image with its spend key to tell a real spend from a ring decoy, and
         * the key image folds in the subaddress secret. Recomputing a
         * subaddress spend against the primary index never matches, so the
         * spend is dismissed as a decoy and its amount is never subtracted:
         * the wallet shows money it no longer has, forever, and later sends
         * fail for insufficient funds while the UI insists otherwise.
         *
         * Optional because a legacy flat backend omits it. Absent is NOT read
         * as primary on the balance path; see `fetchAllBalances`'s
         * `strictSpentSubaddrIndex` option for how that fails closed.
         */
        subaddr_index?: { major: number; minor: number };
      }>;
    }>
  >;

  getUnspentOuts(
    asset: 'xmr' | 'wow',
    address: string,
    viewKey: string,
    boundedRead?: BoundedReadOptions,
  ): Promise<
    ApiResponse<{
      outputs: Array<{
        amount: string;
        public_key: string;
        tx_pub_key: string;
        index: number;
        global_index: number;
        height: number;
        /** Unverified backend-reported transaction identity, not funding evidence. */
        tx_hash?: string;
        rct: string;
        spend_key_images: string[];
        /**
         * Subaddress index this output was received at. The namespaced backend
         * always emits it (`(0,0)` = primary address); a pre-subaddress / legacy
         * flat backend omits it, so it is optional and read as primary when
         * absent. send-handler threads a non-primary index into the wasm spend
         * path so a subaddress output stays spendable (money gate: a wrong/absent
         * index would make the key image mismatch and strand the output).
         */
        subaddr_index?: { major: number; minor: number };
      }>;
      per_byte_fee: number;
      fee_mask: number;
    }>
  >;

  getRandomOuts(
    asset: 'xmr' | 'wow',
    count: number,
    boundedRead?: BoundedReadOptions,
  ): Promise<
    ApiResponse<{
      outputs: Array<{
        global_index: number;
        public_key: string;
        rct: string;
      }>;
    }>
  >;

  submitLwsTx(
    asset: 'xmr' | 'wow',
    txHex: string,
    boundedRead?: BoundedReadOptions,
  ): Promise<ApiResponse<{ success: boolean; status: string }>>;

  getLwsHistory(
    asset: 'xmr' | 'wow',
    address: string,
    viewKey: string,
    boundedRead?: BoundedReadOptions,
  ): Promise<
    ApiResponse<{
      asset: string;
      transactions: Array<{
        txid: string;
        height: number;
        timestamp: string;
        is_pending: boolean;
        /**
         * Unverified backend-reported value. Missing or malformed stays absent;
         * even reported zero does not prove the source transaction was unlocked.
         */
        unlock_time?: number;
        total_received: string;
        spent_outputs: Array<{
          amount: string;
          key_image: string;
          tx_pub_key: string;
          out_index: number;
          /** Subaddress index of the output being spent; see `getLwsBalance`. */
          subaddr_index?: { major: number; minor: number };
        }>;
        payment_id?: string;
        /**
         * Subaddress index this tx was received at (`(0,0)` = primary address).
         * Emitted by the namespaced backend; a legacy flat backend omits it, so
         * it is optional and read as primary when absent. History is display
         * only, so this never gates money movement (the spend path reads the
         * per-OUTPUT index off getUnspentOuts instead).
         */
        subaddr_index?: { major: number; minor: number };
      }>;
      scanned_height: number;
      blockchain_height: number;
    }>
  >;

  registerLws(
    userId: string,
    asset: 'xmr' | 'wow',
    address: string,
    viewKey: string,
    startHeight?: number,
    /**
     * Number of account-0 minor subaddress indices to ask the backend to
     * provision at the LWS alongside registration. Omit (the default) for
     * today's exact behavior: the backend then falls back to its own
     * FEATURE_XMR_SUBADDR_PROVISIONING policy and the field is not even sent.
     */
    subaddrCount?: number,
    /**
     * Restore proof-of-work nonce. Required when the operator prices the
     * requested depth (`/capabilities` -> `restore.pow_*`), ignored otherwise.
     * Bound to `(asset, address, start_height)`.
     *
     * Without it a deep import is refused, and because registration here is
     * best-effort and the rejection is swallowed, the symptom is a balance that
     * reads zero forever with no error. Same gate that made every GRIN balance
     * unreadable on a priced backend.
     */
    restorePowNonce?: number,
    restoreMode?: 'resume' | 'height',
  ): Promise<
    ApiResponse<{ success: boolean; message: string; start_height?: number }>
  >;

  /**
   * Ask the backend to provision account-0 minor subaddress indices
   * `[0 .. maxMinor]` at the LWS, so the LWS attributes receipts on those
   * subaddresses to this account.
   *
   * Returns the backend's `provisioned_minor_max`: the highest minor index it
   * confirms is provisioned. That number is the ONLY source of truth for the
   * client's issuance ceiling (money gate G4): the client must never assume a
   * ceiling from a hardcoded constant, because the LWS's own
   * `--max-subaddresses` can cap the batch below what was asked for. Handing
   * out a subaddress the LWS is not scanning would make funds sent to it
   * INVISIBLE to the wallet.
   *
   * Fails (never resolves to a success) when the backend dialect has no such
   * route: a false success would raise the ceiling with nothing provisioned.
   */
  provisionSubaddrs(
    userId: string,
    asset: 'xmr' | 'wow',
    address: string,
    viewKey: string,
    maxMinor: number,
  ): Promise<ApiResponse<{ provisioned_minor_max: number }>>;

  deactivateLws(
    asset: 'xmr' | 'wow',
    address: string,
  ): Promise<ApiResponse<{ success: boolean; message: string }>>;
}

// LWS route paths per backend dialect. `flat` = legacy backend
// (~/src/smirk-backend); `namespaced` = smirk-backend-core (api.smirk.cash).
// balance / history / register share a path across both dialects; only the
// three SEND-path routes were renamed on the namespaced side (unspent ->
// unspent_outs, decoys -> random_outs, submit -> submit_tx). The client
// previously hardcoded the flat names for all dialects, so XMR/WOW balance
// reads worked against namespaced but every send / tip-fund / tip-sweep 404'd.
const LWS_PATHS = {
  flat: {
    unspent: '/wallet/lws/unspent',
    decoys: '/wallet/lws/decoys',
    submit: '/wallet/lws/submit',
  },
  namespaced: {
    unspent: '/wallet/lws/unspent_outs',
    decoys: '/wallet/lws/random_outs',
    submit: '/wallet/lws/submit_tx',
  },
} as const;

const lwsPath = (client: ApiClient, key: keyof (typeof LWS_PATHS)['flat']): string =>
  LWS_PATHS[client.getWalletApiStyle()][key];

// Preserve legacy request options. Enrolled callers opt into finite terminal-owned I/O.
const boundedTransport = (read: BoundedReadOptions | undefined) => read === undefined
  ? {}
  : { boundedRead: read, redirect: 'error' as const, cache: 'no-store' as const };

export function createWalletLwsMethods(client: ApiClient): WalletLwsMethods {
  const methods:WalletLwsMethods = {
    getWowEvidence(request,boundedRead){return methods.getPrivacyEvidence('wow',request,boundedRead);},
    async getPrivacyEvidence(asset,request, boundedRead) {
      if(asset!=='wow'&&asset!=='xmr')return {error:'Unknown privacy evidence asset',code:'PRIVACY_SOURCE_ASSET'};
      const ringSize=asset==='wow'?22:16;
      if (!boundedRead || client.getWalletApiStyle() !== 'namespaced') {
        return { error: 'WOW source evidence requires bounded namespaced transport', code: 'WOW_SOURCE_TRANSPORT' };
      }
      const indices = request.ring_indices ?? [];
      if (!/^[0-9a-f]{64}$/.test(request.transaction) ||
          (request.prior_tip_height !== undefined &&
            (!Number.isSafeInteger(request.prior_tip_height) || request.prior_tip_height < 0)) ||
          (indices.length !== 0 && indices.length !== ringSize) ||
          indices.some((value, index) => !Number.isSafeInteger(value) || value < 0 ||
            (index > 0 && value <= indices[index - 1]!))) {
        return { error: 'Invalid WOW source request', code: 'WOW_SOURCE_REQUEST' };
      }
      const response = await client.request<WowChainEvidence>(asset==='wow'?'/wallet/lws/wow_evidence':'/wallet/lws/xmr_evidence', {
        method: 'POST', redirect: 'error', cache: 'no-store',
        boundedRead: { ...boundedRead, maxResponseBytes: Math.min(boundedRead.maxResponseBytes, 8 * 1024 * 1024) },
        body: JSON.stringify({ transaction: request.transaction,
          ...(request.prior_tip_height === undefined ? {} : { prior_tip_height: request.prior_tip_height }),
          ring_indices: indices }),
      });
      if (response.error) return response;
      const data = response.data;
      const safe = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
      const output = (value: WowSourceOutput | null) => value !== null && typeof value === 'object' &&
        safe(value.global_index) && safe(value.height);
      // Preserve every source integer exactly when the private caller serializes
      // this response into native verification. Rounded u64 reports are unknown.
      if (!data || (asset==='xmr'&&data.asset!=='xmr') || (asset==='wow'&&data.asset!==undefined) || data.schema_version !== 1 || data.transaction !== request.transaction ||
          !safe(data.inclusion_height) || !safe(data.tip_height) ||
          !Array.isArray(data.output_indices) || data.output_indices.length === 0 || data.output_indices.length > 64 ||
          !data.output_indices.every(safe) || !Array.isArray(data.blocks) || data.blocks.length > 4 ||
          !data.blocks.every(value => value !== null && typeof value === 'object' && safe(value.height)) ||
          !Array.isArray(data.outputs) || data.outputs.length > 64 || !data.outputs.every(output) ||
          !Array.isArray(data.ring) || data.ring.length > ringSize || !data.ring.every(output)) {
        return { error: 'WOW source integers unavailable', code: 'WOW_SOURCE_SCHEMA',
          ...(response.status === undefined ? {} : { status: response.status }) };
      }
      return response;
    },

    registerWowSwapWatch(request,boundedRead){return methods.registerPrivacySwapWatch('wow',request,boundedRead);},
    async registerPrivacySwapWatch(asset,request, boundedRead) {
      if(asset!=='wow'&&asset!=='xmr')return {error:'Unknown privacy watch asset'};
      if (!boundedRead || client.getWalletApiStyle() !== 'namespaced') {
        return { error: 'WOW watch requires bounded namespaced transport' };
      }
      const hex32 = (value: unknown): value is string =>
        typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
      const height = (value: unknown): value is number =>
        Number.isSafeInteger(value) && (value as number) >= 0;
      if (!hex32(request.preparation_digest) || !hex32(request.joint_view_key) ||
          typeof request.address !== 'string' || request.address.length < 90 ||
          request.address.length > 128 || !height(request.restore_origin) ||
          (request.restore_pow_nonce !== undefined && !height(request.restore_pow_nonce))) {
        return { error: 'Invalid WOW watch request' };
      }
      const response = await client.request<WowSwapWatchAcknowledgement>(asset==='wow'?'/wallet/lws/wow_watch':'/wallet/lws/xmr_watch', {
        method: 'POST', redirect: 'error', cache: 'no-store',
        boundedRead: { ...boundedRead, maxResponseBytes: Math.min(boundedRead.maxResponseBytes, 4096) },
        body: JSON.stringify({
          preparation_digest: request.preparation_digest,
          address: request.address,
          joint_view_key: request.joint_view_key,
          restore_origin: request.restore_origin,
          ...(request.restore_pow_nonce === undefined ? {} : { restore_pow_nonce: request.restore_pow_nonce }),
        }),
      });
      if (response.error) return response;
      const ack = response.data;
      if (!ack || (asset==='xmr'&&ack.asset!=='xmr') || (asset==='wow'&&ack.asset!==undefined) || ack.preparation_digest !== request.preparation_digest ||
          ack.address !== request.address || ack.restore_origin !== request.restore_origin ||
          !height(ack.start_height) || !height(ack.scanned_height) || !height(ack.tip_height) ||
          ack.start_height > request.restore_origin || ack.scanned_height < request.restore_origin ||
          ack.scanned_height > ack.tip_height || !hex32(ack.tip_hash) ||
          (ack.registration_id !== undefined && !hex32(ack.registration_id))) {
        return { error: 'WOW watch acknowledgement unavailable',
          ...(response.status === undefined ? {} : { status: response.status }) };
      }
      return response;
    },

    async getLwsBalance(asset, address, viewKey) {
      return client.request('/wallet/lws/balance', {
        method: 'POST',
        body: JSON.stringify({ asset, address, view_key: viewKey }),
      });
    },

    async getUnspentOuts(asset, address, viewKey, boundedRead) {
      return client.request(lwsPath(client, 'unspent'), {
        ...boundedTransport(boundedRead),
        method: 'POST',
        body: JSON.stringify({ asset, address, view_key: viewKey }),
      });
    },

    async getRandomOuts(asset, count, boundedRead) {
      const path = lwsPath(client, 'decoys');
      if (client.getWalletApiStyle() !== 'namespaced') {
        // Legacy flat backend: {asset, count} -> flat {outputs}.
        return client.request(path, {
          ...boundedTransport(boundedRead),
          method: 'POST',
          body: JSON.stringify({ asset, count }),
        });
      }
      // Namespaced random_outs speaks the monero-lws convention: request `mixins`
      // decoys per real output, one amount="0" bucket per output (RingCT). Callers
      // pass the FLAT total (mixins * numInputs), so recover numInputs from the
      // asset's ring size. The response is grouped by amount; flatten it back to
      // the flat {outputs} list every caller (send-handler, tip-claim, harness)
      // already expects, so no caller changes are needed. Each amount group maps
      // to one input's ring, which is exactly how the send-handler slices the pool.
      const mixins = (asset === 'wow' ? 22 : 16) - 1;
      const numInputs = Math.max(1, Math.round(count / mixins));
      const r = await client.request<{
        asset: string;
        amount_outs: Array<{
          amount: string;
          outputs: Array<{ global_index: number; public_key: string; rct: string }>;
        }>;
      }>(path, {
        method: 'POST',
        body: JSON.stringify({ asset, count: mixins, amounts: Array(numInputs).fill('0') }),
        // Decoy fetch can be slow when the backend's monero-lws is cold (it
        // re-pulls the full RCT output distribution at idle, ~15-42s). A generous
        // timeout lets a valid send complete instead of aborting at the 30s
        // default; under real load the distribution stays cached and this is fast.
        ...(boundedRead === undefined ? { timeoutMs: 90_000 } : boundedTransport(boundedRead)),
      });
      if (r.error || !r.data) {
        return {
          error: r.error ?? 'random_outs failed',
          ...(r.status !== undefined ? { status: r.status } : {}),
          ...(r.code !== undefined ? { code: r.code } : {}),
        };
      }
      if (!Array.isArray(r.data.amount_outs) || !r.data.amount_outs.every(group => group && Array.isArray(group.outputs))) {
        return { error: 'Invalid random output groups', code: 'LWS_INVALID_RANDOM_OUTS' };
      }
      return {
        data: { outputs: r.data.amount_outs.flatMap((g) => g.outputs) },
        status: r.status ?? 200,
      };
    },

    async submitLwsTx(asset, txHex, boundedRead) {
      // Only asset + tx_hex. The recipient address, amount, and tx_hash are NOT
      // sent: the LWS broadcasts from the raw tx alone, and transmitting them would
      // expose a sender<->recipient<->amount graph to the operator on every send.
      const path = lwsPath(client, 'submit');
      const init = { ...boundedTransport(boundedRead), method: 'POST', body: JSON.stringify({ asset, tx_hex: txHex }) };
      if (client.getWalletApiStyle() !== 'namespaced') {
        return client.request<{ success: boolean; status: string }>(path, init);
      }
      // The namespaced backend acknowledges submission with {ok: true}.
      // Normalize it to the provider contract used by controlled sends.
      const response = await client.request<{ ok: boolean }>(path, init);
      if (response.error || response.data?.ok !== true) {
        return {
          error: response.error ?? 'Transaction submission was not acknowledged',
          ...(response.status !== undefined ? { status: response.status } : {}),
          ...(response.code !== undefined ? { code: response.code } : {}),
        };
      }
      return { ...response, data: { success: true, status: 'OK' } };
    },

    async getLwsHistory(asset, address, viewKey, boundedRead) {
      // Field-name normalization across dialects. Namespaced smirk-backend-core's
      // TxDto serializes the tx id as `hash` and the mempool flag as `mempool`;
      // the legacy flat backend used `txid` / `is_pending`. Map both to txid /
      // is_pending (defensive `??`) so consumers (e.g. asset-detail.tsx, which
      // reads t.txid / t.is_pending) stay dialect-blind and this method's declared
      // type never changes.
      const r = await client.request<{
        asset: string;
        transactions?: Array<{
          txid?: string;
          hash?: string;
          height: number;
          timestamp: string;
          is_pending?: boolean;
          mempool?: boolean;
          unlock_time?: unknown;
          total_received: string;
          spent_outputs?: Array<{
            amount: string;
            key_image: string;
            tx_pub_key: string;
            out_index: number;
            subaddr_index?: { major: number; minor: number };
          }>;
          payment_id?: string;
          subaddr_index?: { major: number; minor: number };
        }>;
        scanned_height?: number;
        blockchain_height?: number;
      }>('/wallet/lws/history', {
        ...boundedTransport(boundedRead),
        method: 'POST',
        body: JSON.stringify({ asset, address, view_key: viewKey }),
      });
      if (r.error || !r.data) {
        return {
          ...(r.error !== undefined ? { error: r.error } : {}),
          ...(r.status !== undefined ? { status: r.status } : {}),
          ...(r.code !== undefined ? { code: r.code } : {}),
        };
      }
      const d = r.data;
      return {
        data: {
          asset: d.asset,
          transactions: (d.transactions ?? []).map((t) => ({
            txid: t.txid ?? t.hash ?? '',
            height: t.height,
            timestamp: t.timestamp,
            is_pending: t.is_pending ?? t.mempool ?? false,
            ...(typeof t.unlock_time === 'number'
              && Number.isSafeInteger(t.unlock_time)
              && t.unlock_time >= 0
              ? { unlock_time: t.unlock_time } : {}),
            total_received: t.total_received,
            spent_outputs: t.spent_outputs ?? [],
            ...(t.payment_id !== undefined ? { payment_id: t.payment_id } : {}),
            // Passed through verbatim when present. Absent on the legacy flat
            // dialect, and left absent rather than defaulted to `(0,0)` so a
            // consumer can tell "primary" from "this backend doesn't say".
            ...(t.subaddr_index !== undefined ? { subaddr_index: t.subaddr_index } : {}),
          })),
          scanned_height: d.scanned_height ?? 0,
          blockchain_height: d.blockchain_height ?? 0,
        },
        ...(r.status !== undefined ? { status: r.status } : {}),
      };
    },

    async registerLws(userId, asset, address, viewKey, startHeight, subaddrCount, restorePowNonce, restoreMode) {
      const response = await client.request<{
        success?: unknown; ok?: unknown; message?: unknown; start_height?: unknown;
      }>('/wallet/lws/register', {
        method: 'POST',
        body: JSON.stringify({
          user_id: userId,
          asset,
          address,
          view_key: viewKey,
          start_height: startHeight,
          ...(restoreMode !== undefined ? { restore_mode: restoreMode } : {}),
          // Omitted unless solved, so an unpriced backend receives exactly the
          // body it received before and the field is absent rather than null.
          ...(restorePowNonce !== undefined ? { restore_pow_nonce: restorePowNonce } : {}),
          // Only present when the caller asked for a batch. Omitted otherwise,
          // so the request body is byte-identical to before and the backend
          // applies its own FEATURE_XMR_SUBADDR_PROVISIONING default.
          ...(subaddrCount !== undefined ? { subaddr_count: subaddrCount } : {}),
        }),
      });
      const status = response.status !== undefined ? { status: response.status } : {};
      const data = response.data;
      const acknowledged = client.getWalletApiStyle() === 'namespaced'
        ? data?.ok === true : data?.success === true;
      if (response.error || !data || !acknowledged) {
        return { ...status, error: response.error ?? 'The backend did not confirm scan registration.' };
      }
      if (data.start_height != null
        && (typeof data.start_height !== 'number' || !Number.isSafeInteger(data.start_height) || data.start_height < 0)) {
        return { ...status, error: 'The backend returned an invalid scan start height after registration.' };
      }
      return { ...status, data: {
        success: true,
        message: typeof data.message === 'string' ? data.message : '',
        ...(typeof data.start_height === 'number' ? { start_height: data.start_height } : {}),
      } };
    },

    async provisionSubaddrs(userId, asset, address, viewKey, maxMinor) {
      if (client.getWalletApiStyle() !== 'namespaced') {
        // The legacy flat backend has no provisioning route. Report it as an
        // error, NOT a no-op success: the caller uses the returned ceiling to
        // decide whether it may hand out a subaddress, and a fake success would
        // green-light an address the LWS is not scanning (invisible funds).
        return { error: 'subaddress provisioning is not supported on this backend' };
      }
      if (!Number.isInteger(maxMinor) || maxMinor < 0) {
        return { error: `invalid maxMinor ${maxMinor}` };
      }
      const r = await client.request<{ provisioned_minor_max?: unknown }>(
        '/wallet/lws/provision_subaddrs',
        {
          method: 'POST',
          body: JSON.stringify({
            user_id: userId,
            asset,
            address,
            view_key: viewKey,
            max_minor: maxMinor,
          }),
        },
      );
      if (r.error || !r.data) {
        return {
          error: r.error ?? 'provision_subaddrs failed',
          ...(r.status !== undefined ? { status: r.status } : {}),
          ...(r.code !== undefined ? { code: r.code } : {}),
        };
      }
      // Fail closed on a body we can't read a ceiling out of. Silently
      // substituting `maxMinor` (or 0-as-success) here is exactly the bug that
      // strands funds: the caller would trust a ceiling nobody provisioned.
      const max = r.data.provisioned_minor_max;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 0) {
        return {
          error: 'provision_subaddrs returned no usable provisioned_minor_max',
          ...(r.status !== undefined ? { status: r.status } : {}),
        };
      }
      return { data: { provisioned_minor_max: max }, status: r.status ?? 200 };
    },

    async deactivateLws(asset, address) {
      // No /wallet/lws/deactivate route exists on namespaced smirk-backend-core
      // (only register/balance/history/unspent_outs/random_outs/submit_tx/height/
      // confirmations), so POSTing there is a guaranteed 404. This runs
      // best-effort after an XMR/WOW tip claim purely for server resource hygiene,
      // so on the namespaced dialect resolve as a success no-op and skip the doomed
      // call; the legacy flat backend does expose the route.
      if (client.getWalletApiStyle() === 'namespaced') {
        return {
          data: { success: true, message: 'deactivate not supported on this backend' },
        };
      }
      return client.request('/wallet/lws/deactivate', {
        method: 'POST',
        body: JSON.stringify({ asset, address }),
      });
    },
  };
  return methods;
}
