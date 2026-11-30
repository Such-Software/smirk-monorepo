# Store listings: Smirk Wallet v0.3.1

> Status: stable · Updated 2026-10-09 · Applies to: Smirk client source

Source of truth for what goes in the Chrome Web Store and addons.mozilla.org
listings. Edit here, paste from here, so the two stores cannot drift apart.

Screenshots are generated, not hand-made:

```
MARKETING_SHOTS=1 BACKEND_URL=https://api.smirk.cash/api/v1 \
  npx playwright test tests/marketing-shots.spec.ts        # popup shape
node scripts/make-store-shots.mjs                          # composite
```

Both from `packages/e2e`. Capture against PRODUCTION: a listing showing
`http://127.0.0.1:8080` on the backend screen is not shippable. Finished
canvases land in `~/Build/smirk-marketing/store/chrome/` at the required
1280x800.

Captions live in `CAPTIONS` in `make-store-shots.mjs` and must describe what is
visible in their own frame. Three of them once did not, and a caption a reader
disproves by looking at the picture is worse than no caption.

## Name

    Smirk Wallet

## Short description / summary

Within the [Chrome manifest's 132-character limit](https://developer.chrome.com/docs/extensions/reference/manifest/description). Kept identical to the
`description` field in `manifest.json` and `manifest.firefox.json`, because
Chrome reads the listing summary from the manifest on first upload and a
mismatch is confusing later.

    Bitcoin, Litecoin, Monero, Wownero and Grin wallet with Nostr. Your spending keys stay on your device.

This replaced "Non-custodial multi-currency tip wallet for Telegram, Discord,
and more", which described v0.2.x. Tipping is still in the product; it is no
longer the whole of it.

## Detailed description

    Smirk: Non-Custodial Tipping Wallet

    Smirk is a private, non-custodial wallet for Bitcoin, Litecoin, Monero, Wownero and Grin, with a Nostr identity built in. One extension, five chains, one backup.

    YOUR KEYS NEVER LEAVE YOUR DEVICE
    Your seed is created on your device and encrypted with your password. It is never sent to any server. Smirk's server shows balances and broadcasts transactions; it cannot move your coins. For Monero, Wownero and Grin it receives a view-only key so it can see incoming payments. It can never spend them.

    PRIVACY COINS, DONE PROPERLY
    Full Monero and Wownero light-wallet support, with history built only from your own outputs. Grin also uses our new open-source light-wallet system backend to offer seamless usage without having to wait on long wallet syncs.

    SWAP BETWEEN CHAINS
    Swap between supported coins inside the wallet through Trocador or THORChain, or trade supported pairs peer to peer with BasicSwap. Before you confirm you see the estimate, the provider's fees in the coin they are charged in, any Smirk swap fee as its own line (at most 1%), and any price limit the swap carries. Swap providers are third parties: none is contacted until you choose it.

    A NOSTR IDENTITY FROM THE SAME SEED
    Your Nostr key comes from your wallet seed, so your identity is restored with your backup. Use it on Nostr sites through the built-in NIP-07 signer, claim a readable name@domain handle, keep separate burner identities, or import an nsec you already have.

    MESSAGES AND TIPS IN ONE INBOX
    Send end-to-end encrypted messages, and send or receive tips over Nostr.

    WORKS WITH WEB APPS, ON YOUR TERMS
    Sites can request a payment or a signature. You see exactly what you are approving. Grant scoped permissions if you want them, see every connected site, and revoke any of them in Settings. Optionally require your password for every send or signature, even while the wallet is unlocked.

    FAST AND PREDICTABLE
    Balances appear instantly from the last known state, then refresh. Fiat estimates are shown before you send, and the fee you see is the fee you sign.

    RUN IT YOURSELF
    Smirk uses our server by default. You can point it at your own, and the server is open source.

    ALSO ON DESKTOP AND FIREFOX
    The same wallet is available for Firefox and as a desktop app for Windows, macOS and Linux.

    OPEN SOURCE, MIT LICENSED
    https://github.com/Such-Software/smirk-monorepo

Keep the CAPS headers. Neither store renders markdown, and they are the only
structure a plain-text field allows.

## Version notes for v0.3.1

For AMO's per-version "Release notes" field and the GitHub release body. Plain
text, user-facing.

    What's new in 0.3.1

    - Tap any transaction to see its details: amount, fee, time, confirmations and, for your sends, the recipient.
    - Funds sitting at addresses from older Smirk versions are found and can be moved to your current address in one step. Old tips can be claimed from the wallet.
    - Send tips to an npub, a name@domain handle or a Smirk username, delivered privately over Nostr.
    - Swap Bitcoin and Litecoin through THORChain, with every fee shown before you confirm.
    - Signing in to a website takes one approval and one password.
    - USD value at the top of each coin's page.
    - Fixed: the Firefox popup layout, including LibreWolf and other privacy-hardened builds.
    - Fixed: wallets created before v0.3 can sign in again with their existing account.
    - Security fixes for website signing requests and tip claim keys.

## Category

- Chrome: Productivity  (there is no wallet or finance category; every other
  wallet extension lands here)
- AMO: Privacy & Security

## Screenshots

Chrome takes 1280x800 or 640x400, up to 5. AMO has no fixed size and takes the
same files. Use these five, in order, because the first is the one shown in
search results:

1. `01-home-balances`     five chains, one wallet
2. `06-nostr-identity`    a Nostr identity from your seed
3. `05-inbox`             tips and encrypted messages
4. `07-self-host-backend` run your own backend
5. `04-swap`              swap between chains

`02-receive-xmr`, `03-send-btc` and `08-settings` are built too and are fine as
substitutes; five is the cap.

## Promo tiles (Chrome only)

Required only for the featured collections, but the store looks unfinished
without the small tile:

- small marquee 440x280
- marquee 1400x560

Not generated yet. They need artwork rather than screenshots, so they come from
`~/src/such-graphics`, not from this pipeline.

## Permission justifications

Chrome asks for these in the Privacy tab, one per permission, and rejects empty
ones. AMO reviewers read the same reasoning. Answer literally; both stores
compare the answer against the code.

| Permission | Justification |
| --- | --- |
| `storage` | Stores the password-encrypted seed, wallet settings and per-site permission grants locally. The seed and the spend keys derived from it never leave the device, and neither do the permission grants; what the wallet does send to a backend is listed under Data disclosures below. |
| `alarms` | Wakes the service worker on a schedule to refresh balances and to enforce the auto-lock timeout. MV3 service workers are killed when idle, so a timer alone cannot do this. |
| `notifications` | Notifies the user when a payment arrives or a site is waiting on an approval. |
| `offscreen` | Keeps long-running wallet registration and proof-of-work jobs alive when Chrome suspends a popup or service worker. Sensitive signing remains in an authorized wallet context. |
| `nativeMessaging` (optional, Chrome on macOS) | When the user asks to check Smirk Desktop, contacts the installed local host to read desktop availability or request the supported chains from its configured backend over Tor. Requests contain only a version and action. This permission gives the connector no signing authority. |
| `clipboardRead` | Pastes an address, a Grin slatepack or a tip link, all of which are far too long to retype. |
| `clipboardWrite` | Copies the user's receive address or slatepack to the clipboard. |
| `<all_urls>` | See below. |

### `<all_urls>`

The one that gets extensions rejected, so answer it precisely:

    Smirk injects a wallet provider (window.smirk) into pages so that web apps
    can request payments and signatures, in the same way an Ethereum wallet
    injects a provider. A wallet cannot know in advance which sites a user will
    use, so the content script must be able to run on any http/https page.

    The content script only announces that a wallet is present and relays
    messages the page explicitly sends to it. It does not read page content, and
    it does not act on any site the user has not granted. No site gets an
    address, balance, signature or payment outside the permissions the user
    granted. Sensitive requests use the wallet approval flow; allowed scoped
    requests can reuse an existing grant.

    Users who do not want this at all can turn the injection off entirely in
    Settings ("Disable window.smirk on websites").

That last sentence matters to reviewers, and it is true: the toggle is on the
Settings screen and visible in screenshot 08.

## Data disclosures (Chrome Privacy tab)

A light wallet is not a zero-transmission extension, and answering as if it were
is a false declaration. Smirk does not custody funds and cannot spend them, but
it does send chain-lookup data to a Smirk backend, because that is how a light
wallet gets a balance without downloading the chain. Declare that plainly.
Reviewers compare these answers against the code, so each one below cites the
call that justifies it.

Tick these data types:

- **Financial and payment information** (`packages/core/src/api/wallet-lws.ts`,
  `wallet-utxo.ts`, `grin.ts`). To show balances and build transactions the
  wallet sends, per asset: the user's own public receive address; for
  Monero/Wownero, the account's private VIEW key; for Grin, a `rewind_hash`
  view credential. The backend runs the light-wallet servers that scan the chain
  with those credentials and return balance, transaction history and unspent
  outputs. It also sends already-signed transaction bytes for broadcast. A view
  key and a `rewind_hash` are read-only by construction: they reveal incoming
  transactions, they cannot authorize a spend.
- **Authentication information** (same files, plus
  `packages/core/src/api/auth.ts`). The Monero/Wownero view key and the Grin
  `rewind_hash` are credentials, so declare them here as well rather than
  arguing about which box they belong in. The wallet also holds a backend
  session token, and authenticates requests by signing them with a key that
  never leaves the device.
- **Personally identifiable information** (`packages/core/src/api/auth.ts`,
  `social.ts`). On first run the wallet registers a one-way SHA-256 **seed
  fingerprint** plus the per-chain **public** keys, which is what lets someone
  send the user a tip. Claiming a handle publishes a `name@domain` NIP-05
  address, and linking Telegram/Discord stores that link. The handle and the
  Nostr identity are public by design; the user chooses whether to have them.
- **Personal communications** (Nostr features). Nostr direct messages are
  end-to-end encrypted on the device and relayed as ciphertext; public room messages and feed posts include the author’s public key and content.
  Selected relays and other readers can read, retain and redistribute them. The wallet transmits both, so declare it.

Swaps and tip recovery send the same kinds of data to parties other than the
Smirk backend, each only after the user chooses it. They fall under the
**Financial and payment information** box above; name them in the review notes
so a reviewer watching the network sees nothing undeclared:

- **BasicSwap**. Offers and bids use the selected relay. When the user approves
  deposit monitoring, the selected backend receives the swap-specific joint private
  view key and can recognize incoming deposits for that trade. A separate funding
  fee check sends the wallet’s XMR or WOW address and private view key to that backend,
  which can recognize other incoming payments to that wallet. Neither key authorizes spending.
- **Trocador** (`packages/swap/src/trocador.ts`), client-direct to
  `api.trocador.app`: pair and amount for a quote, receive and refund addresses
  on confirm.
- **THORChain** (`packages/swap/src/thorchain.ts`), client-direct to Liquify's
  public gateway `gateway.liquify.com`, only after the user taps the THORChain
  card: pool and vault lookups, then pair and amount, then the receive address
  (and a Monero refund address) on confirm, and the deposit txid for status.
  When the wallet server advertises an affiliate (`swaps.thorchain.affiliate`),
  the quote names that THORName with a fee capped at 100 basis points (25 on the
  smirk.cash server), shown to the user as its own "Smirk fee" line; the name is first looked up at the same
  gateway (`/thorchain/thorname/<name>`, `/thorchain/lastblock`) and dropped if
  it does not exist or has expired.
- **Server-brokered providers** (today only NonLogs, `packages/extension/src/popup/nonlogs.ts`),
  turned off on the smirk.cash server, so the wallet does not list or contact
  them. A self-hosted server may enable one through `/swaps/nonlogs/*`; the
  wallet then shows it as its own card, and pair, amount, payout and refund
  addresses pass through that server to the provider under the operator's
  account, with a 90-day record linking the user to the swap, without addresses
  or amounts.
- **Neroswap** (`packages/extension/src/popup/routes/swap.tsx`), WOW and GRIN
  price lookups at `neroswap.com`, only on the user's tap.
- **The old Smirk server** (`packages/extension/src/popup/legacy-tips.ts`),
  `backend.smirk.cash`, only when the user taps to find tips sent to a v0.2
  wallet: a BIP-137 sign-in with the pre-v0.3 BTC key, which creates an empty
  account there if that key never had one.

Opening the Swap tab contacts none of these; `packages/e2e/layout/swap-exposure.spec.ts`
holds that line.

Do NOT tick these, and the code backs that up:

- Health information: never touched.
- Location: no geolocation API, no location lookup. The backend sees request IPs
  as any server does. The application uses keyed hashes for rate-limit
  records; infrastructure and third-party logging are separate policies.
- Web history and user activity: the content script announces the wallet and
  relays only messages a page explicitly sends it. Per-site permission grants
  stay in local `storage`; no browsing data, page content or site list is
  transmitted.

Certifications, all three of which we can sign:

- Not being sold to third parties.
- Not being used or transferred for purposes unrelated to the single purpose.
  Everything above is used only to look up chain data for the user's own wallet,
  route tips to them, deliver messages they chose to send, and carry out swaps
  they asked for.
- Not being used or transferred to determine creditworthiness or for lending.

What never leaves the device, and say so in the same breath so the disclosure
does not read as worse than it is: the seed phrase, every private SPEND key, the
Nostr secret key and the encryption password. All signing happens locally.
Nobody holding what the backend receives can move the user's funds. The backend
is open source and self-hostable, so a user who does not want to send this to us
can point the wallet at their own server (see the "RUN YOUR OWN SERVER"
paragraph in the detailed description).

Single purpose statement:

    Smirk is a cryptocurrency wallet. It stores the user's keys locally, shows
    balances, sends and receives payments, and lets websites request payments
    and signatures with the user's explicit approval.

### Firefox: `data_collection_permissions`

AMO asks the same question in the manifest rather than in a web form, so
`manifest.firefox.json` carries the same answer in Mozilla's vocabulary. The two
must never disagree:

    "data_collection_permissions": {
      "required": [
        "financialAndPaymentInfo",
        "authenticationInfo",
        "personallyIdentifyingInfo",
        "personalCommunications"
      ]
    }

One entry per ticked bullet above, in the same order. `"none"` is only for an
extension that transmits nothing, which a light wallet is not, and Mozilla
requires the key on new submissions. `technicalAndInteraction` is deliberately
absent: Mozilla accepts it only in `optional`, and everything listed above is
required for the wallet to function, so there is nothing here a user could
decline and still have working balances. The seed fingerprint is therefore
declared under `personallyIdentifyingInfo`, the stricter of the two readings.

## AMO: source code submission

AMO requires a source upload whenever the submitted files are minified or
bundled, which ours are. The reviewer has to rebuild `dist/` from that archive,
so the instructions must cover the Rust/WASM toolchain too, not just npm. The
archive is `git archive HEAD`, `crates/smirk-wasm/pkg/` is gitignored and so is
absent from it, and `@smirk/wasm`'s own `build` script is only `tsc`: the
compiled bundle comes from the root `Makefile`'s `wasm` target, which needs
cargo. A reviewer handed npm-only steps gets `[copy-monorepo-assets] WASM bundle
missing` from the vite plugin and the review stalls. Include a `README.md` at
the root of the source archive:

    Build environment
      Linux x86_64 (macOS arm64 also reproduces)
      Node 22.x or newer, npm as shipped
        with that Node release
      GNU make
      Rust via rustup. The exact version and the wasm32-unknown-unknown
        target are pinned in rust-toolchain.toml at the root of this archive;
        rustup reads that file and selects and installs the right toolchain on
        its own. Do not pass +stable or set a rustup default: a different rustc
        produces functionally-equivalent but not byte-identical wasm.
      wasm-bindgen CLI 0.2.121, which MUST match the version in Cargo.lock
      clang, whose version also affects the wasm: secp256k1zkp compiles C into
        it. The exact compiler used for this release is recorded in
        TOOLCHAIN-v0.3.1.txt alongside SHA256SUMS. Everything else in the
        package reproduces without matching it.

    Toolchain setup
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
      cargo install wasm-bindgen-cli --version 0.2.121

    Build
      unzip smirk-wallet-source-v0.3.1.zip -d smirk
      cd smirk
      npm ci
      make ext-firefox

    `make ext-firefox` runs two steps and both are required, in this order.
    Run them by hand if you would rather not use make:

      1. make wasm, because crates/smirk-wasm/pkg/ is gitignored and is
         therefore NOT in this archive. It is exactly:

           RUSTFLAGS="--remap-path-prefix=$PWD=/smirk --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=${RUSTUP_HOME:-$HOME/.rustup}=/rustup" \
             cargo build -p smirk-wasm --target wasm32-unknown-unknown --release
           wasm-bindgen --target no-modules \
             --out-dir crates/smirk-wasm/pkg \
             target/wasm32-unknown-unknown/release/smirk_wasm.wasm
           node crates/smirk-wasm/postprocess.mjs

         The --remap-path-prefix flags keep the build directory and the cargo
         and rustup homes out of the binary, which is what makes the .wasm
         byte-identical no matter where it is built. The postprocess step replaces the
         require("env") C-import placeholders with no-ops and appends the ESM
         export, so it cannot be skipped.

      2. node scripts/build-workspaces.mjs firefox, which builds every
         workspace library in derived topological order and then runs
         build:firefox in @smirk/extension.

    Output
      packages/extension/dist/, which is what the submitted zip contains.

    Cargo.lock references two git sources (jwinterm/grin-wallet and
    mimblewimble/grin). They are DEV-ONLY cross-validation test deps of the
    grin-ext crate and are not compiled by this build: `cargo build -p
    smirk-wasm` resolves from crates.io plus the sibling path crates under
    crates/, which are all present in this archive, so nothing fetches them.

Note that `build:firefox` is `vite build && cp manifest.firefox.json
dist/manifest.json`: it writes to the SAME `dist/` as `build:chrome` and only
swaps the manifest afterwards. So a tree where Chrome was built last contains a
Chrome manifest, and a reviewer following the steps above on a clean checkout
gets the Firefox one. Do not hand a reviewer a build script that runs both.

Verify that these instructions actually reproduce the artifact before attaching
them. An unreproducible source upload is the most common cause of an AMO review
stalling for weeks.

## Support and legal

Both stores require these and reject placeholders:

- Homepage: https://smirk.cash
- Support: https://github.com/Such-Software/smirk-monorepo/issues
- Privacy policy: https://smirk.cash/privacy  (must resolve BEFORE submitting;
  both stores fetch it)
- License: MIT

## Pre-submit checklist

- [ ] `manifest.json` and `manifest.firefox.json` versions match the git tag
      (`node scripts/bump-version.mjs <semver> --check` exits 0 only when every
      shipped file, both manifests included, is already at that version)
- [ ] Tests and typecheck pass on the exact commit the zips were built from.
      There is no release-only build flag any more: `VITE_SMIRK_RELEASE` has no
      readers left in the source, so setting it changes nothing and its absence
      guards nothing
- [ ] The data disclosures above still match the code, and the Firefox
      `data_collection_permissions` list still matches those disclosures
- [ ] https://smirk.cash/privacy names every third party listed under Data
      disclosures (the smirk-website privacy page, section G), and no longer says
      that no swap data leaves the device until a quote is requested
- [ ] Screenshots captured against production, not a local backend
- [ ] Every caption describes what its own frame shows
- [ ] https://smirk.cash/privacy resolves
- [ ] AMO source archive rebuilds the submitted zip
