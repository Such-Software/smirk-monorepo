/** Fundless checks of the actual wallet WASM; synthetic secrets remain in memory. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const argv = process.argv.slice(2);
if (argv.length !== 2 || argv[0] !== '--pkg') {
  console.error('Usage: node scripts/grin-wallet-flows-wasm.mjs --pkg GENERATED_PKG');
  process.exit(2);
}
const pkg = resolve(argv[1]);
let phase = 'initialize', passed = 0;
const check = value => { if (!value) throw new Error('Grin WASM property failed'); };
const parse = text => JSON.parse(text);
const savedWarn = console.warn, savedError = console.error;
let diagnostics = 0;
console.warn = console.error = () => { diagnostics += 1; };
try {
  const { wasm_bindgen: wasm } = await import(pathToFileURL(resolve(pkg, 'smirk_wasm.js')).href);
  await wasm({ module_or_path: await readFile(resolve(pkg, 'smirk_wasm_bg.wasm')) });
  phase = 'slatepack_payload_lengths';
  const plaintextHex = '010203';
  const validBin = wasm.grin_slatepack_bin_encode_plain(plaintextHex, undefined);
  const transportMnemonic = generateMnemonic(wordlist);
  const transportSecret = wasm.grin_slatepack_address_secret(transportMnemonic, 0);
  const transportAddress = wasm.grin_slatepack_address(transportMnemonic, 0, 'mainnet');
  const transportPublic = wasm.grin_slatepack_address_to_pubkey_hex(transportAddress);
  const rejected = action => {
    let error;
    try { action(); } catch (caught) { error = caught; }
    // Result errors cross the WASM boundary as strings; traps are objects.
    check(typeof error === 'string');
  };
  for (const mode of [0, 1]) {
    for (const length of [4n, 65_536n, 0xffff_ffffn, 0x1_0000_0000n, 0x1_0000_0003n, 0xffff_ffff_ffff_ffffn]) {
      const bytes = Buffer.from(validBin, 'hex');
      bytes[2] = mode;
      bytes.writeBigUInt64BE(length, 9);
      const malformedHex = bytes.toString('hex');
      const armored = wasm.grin_slatepack_armor(malformedHex);
      rejected(() => wasm.grin_slatepack_bin_decode(malformedHex));
      rejected(() => wasm.grin_slatepack_unpack(armored));
      rejected(() => wasm.grin_slatepack_unpack_with_secret(armored, transportSecret));
      check(parse(wasm.grin_slatepack_bin_decode(validBin)).payload_hex === plaintextHex);
    }
  }
  passed += 1;

  phase = 'slatepack_valid_transports';
  const plainPack = wasm.grin_slatepack_pack_plain(plaintextHex, transportAddress);
  check(parse(wasm.grin_slatepack_unpack(plainPack)).payload_hex === plaintextHex);
  check(parse(wasm.grin_slatepack_unpack_with_secret(plainPack, transportSecret)).payload_hex === plaintextHex);
  const encryptedPack = wasm.grin_slatepack_pack_encrypted(plaintextHex, transportAddress, transportPublic);
  const encrypted = parse(wasm.grin_slatepack_unpack(encryptedPack));
  check(encrypted.mode === 'encrypted' && encrypted.sender === null && encrypted.payload_hex !== plaintextHex);
  const opened = parse(wasm.grin_slatepack_unpack_with_secret(encryptedPack, transportSecret));
  check(opened.sender === transportAddress && opened.payload_hex === plaintextHex);
  passed += 1;

  const nonce = () => wasm.grin_random_secret_nonce();
  const extended = () => parse(wasm.grin_derive_extended_key(generateMnemonic(wordlist))).extended_private_key_hex;
  const alice = extended(), bob = extended();
  const invoice = (key, amount, fee, index) => parse(wasm.grin_create_invoice(JSON.stringify({
    extended_private_key_hex: key, amount, fee, kernel_kind: 'plain', output_path: [0, 0, index, 0],
    kernel_offset_hex: nonce(), receiver_kernel_nonce_hex: nonce(), bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce(),
  })));
  // This output is synthetic and has never existed on a chain.
  const inputOutput = invoice(alice, 100_000_000_000, 0, 0).output;
  const inputs = [{ path: inputOutput.path, amount: inputOutput.amount, commitment_hex: inputOutput.commitment_hex, is_coinbase: false }];

  phase = 'standard_exchange';
  const send = parse(wasm.grin_create_send_transaction(JSON.stringify({
    extended_private_key_hex: alice, inputs, amount: 11_000_000_000, fee: 23_000_000,
    kernel_kind: 'plain', change_path: [0, 0, 1, 0], kernel_offset_hex: nonce(), kernel_nonce_hex: nonce(),
    bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce(),
  })));
  const received = parse(wasm.grin_sign_incoming_send_slate(JSON.stringify({
    extended_private_key_hex: bob, s1_slate_json: send.slate_json, output_path: [0, 0, 0, 0],
    receiver_kernel_nonce_hex: nonce(), bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce(),
  })));
  const sendParams = { s2_slate_json: received.slate_json, sender_context_json: send.sender_context_json, sender_inputs: inputs, change_output: send.change_output };
  const canonicalSend = wasm.grin_prepare_finalize_send(JSON.stringify(sendParams));
  const ownSend = parse(send.slate_json).sigs[0];
  check(parse(canonicalSend).sigs.some(value => value.xs === ownSend.xs && value.nonce === ownSend.nonce && value.part == null));
  check(wasm.grin_prepare_finalize_send(JSON.stringify(sendParams)) === canonicalSend);
  passed += 1;
  const completedSend = parse(wasm.grin_finalize_send_slate(JSON.stringify({ ...sendParams, s2_slate_json: canonicalSend })));
  check(completedSend.tx_bytes_hex.length > 0 && completedSend.tx_json.body.outputs.length === 2);
  check(parse(completedSend.slate_json).sigs.every(value => typeof value.part === 'string'));
  check(completedSend.final_signature_hex.length === 128);
  passed += 1;

  phase = 'standard_receiver_proof';
  const initial = parse(parse(wasm.grin_sender_init_s1(crypto.randomUUID(), 10n, 1n, 'plain',
    undefined, undefined, nonce(), nonce(), nonce())).slate_json);
  const sender = wasm.grin_slatepack_address_to_pubkey_hex(
    wasm.grin_slatepack_address(generateMnemonic(wordlist), 0, 'mainnet'));
  initial.proof = { saddr: sender, raddr: transportPublic };
  const receive = extended_private_key_hex => parse(wasm.grin_sign_incoming_send_slate(JSON.stringify({
    extended_private_key_hex, s1_slate_json: JSON.stringify(initial), output_path: [0, 0, 0, 0],
    receiver_kernel_nonce_hex: nonce(), bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce(),
  })));
  rejected(() => receive(bob));
  const signed = receive(parse(wasm.grin_derive_extended_key(transportMnemonic)).extended_private_key_hex);
  const proof = parse(wasm.grin_slate_v4_from_bin_hex(signed.slate_bin_hex)).proof;
  check(proof.rsig === parse(signed.slate_json).proof.rsig);
  check(wasm.grin_verify_payment_proof(10n, signed.kernel_excess_hex, sender, transportPublic, proof.rsig));
  passed += 1;

  phase = 'invoice_fee_and_preparation';
  const request = invoice(bob, 11_000_000_000, 0, 1);
  const compactI1 = parse(request.slate_json); delete compactI1.fee;
  const i1 = JSON.stringify(compactI1);
  const quotedFee = BigInt(wasm.grin_quote_invoice_fee(i1, JSON.stringify(inputs)));
  check(quotedFee > 0n && quotedFee === BigInt(wasm.grin_quote_invoice_fee(i1, JSON.stringify(inputs))));
  passed += 1;
  const payerParams = {
    extended_private_key_hex: alice, i1_slate_json: i1, inputs, change_path: [0, 0, 2, 0],
    sender_kernel_nonce_hex: nonce(), sender_kernel_offset_hex: nonce(), bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce(),
  };
  const paid = parse(wasm.grin_sign_invoice(JSON.stringify(payerParams)));
  const replayed = parse(wasm.grin_sign_invoice(JSON.stringify(payerParams)));
  check(paid.slate_json === replayed.slate_json && paid.slate_bin_hex === replayed.slate_bin_hex);
  check(paid.sender_context_json === replayed.sender_context_json);
  check(BigInt(parse(paid.slate_json).fee) === quotedFee);
  passed += 1;

  phase = 'invoice_finalize';
  const invoiceParams = { i2_slate_json: paid.slate_json, receiver_context_json: request.receiver_context_json, sender_inputs: inputs };
  const canonicalInvoice = wasm.grin_prepare_finalize_invoice(JSON.stringify(invoiceParams));
  const ownInvoice = parse(request.slate_json).sigs[0];
  check(parse(canonicalInvoice).sigs.some(value => value.xs === ownInvoice.xs && value.nonce === ownInvoice.nonce && value.part == null));
  const completedInvoice = parse(wasm.grin_finalize_invoice(JSON.stringify({ ...invoiceParams, i2_slate_json: canonicalInvoice })));
  check(completedInvoice.tx_bytes_hex.length > 0 && completedInvoice.tx_json.body.outputs.length === 2);
  check(completedInvoice.final_signature_hex.length === 128);
  passed += 1;

  phase = 'required_payer_offset';
  const missingOffset = { ...payerParams }; delete missingOffset.sender_kernel_offset_hex;
  let refused = false;
  try { wasm.grin_sign_invoice(JSON.stringify(missingOffset)); } catch { refused = true; }
  check(refused);
  passed += 1;

  phase = 'runtime_diagnostics'; check(diagnostics === 0);
  console.warn = savedWarn; console.error = savedError;
  console.log(JSON.stringify({ check: 'actual Grin wallet WASM', passed, failed: 0, syntheticInputs: true, backendCalls: 0, broadcasts: 0 }));
} catch {
  console.warn = savedWarn; console.error = savedError;
  console.error(`Grin wallet WASM check refused at ${phase}; values withheld.`);
  process.exitCode = 1;
}
