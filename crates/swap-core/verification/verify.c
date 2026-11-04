/* Fixed public-input bridge. No caller-selected context, generators or bit count. */
#include <stddef.h>
#include <string.h>
#include "secp256k1.h"
#include "secp256k1_preallocated.h"
#include "secp256k1_dleag.h"
#include "secp256k1_ecdsaotves.h"

#define SMIRK_PROOF_BYTES 48893u
#define SMIRK_CIPHERTEXT_BYTES 196u
#define SMIRK_CONTEXT_BYTES 4096u

typedef union {
    long double alignment;
    void *pointer_alignment;
    unsigned char bytes[SMIRK_CONTEXT_BYTES];
} smirk_context_storage;

static secp256k1_context *smirk_context_create(smirk_context_storage *storage) {
    if (secp256k1_context_preallocated_size(SECP256K1_CONTEXT_NONE) > sizeof(storage->bytes)) return NULL;
    return secp256k1_context_preallocated_create(storage->bytes, SECP256K1_CONTEXT_NONE);
}

static int smirk_canonical_secp(const secp256k1_context *ctx, const unsigned char *encoded) {
    secp256k1_pubkey point;
    unsigned char canonical[33];
    size_t length = sizeof(canonical);
    return secp256k1_ec_pubkey_parse(ctx, &point, encoded, 33) == 1 &&
        secp256k1_ec_pubkey_serialize(ctx, canonical, &length, &point, SECP256K1_EC_COMPRESSED) == 1 &&
        length == 33 && memcmp(encoded, canonical, 33) == 0;
}

int smirk_basicswap_verify_dleag(const unsigned char *proof, size_t length,
    const unsigned char *secp, const unsigned char *ed) {
    smirk_context_storage storage;
    secp256k1_context *ctx;
    int valid;
    if (proof == NULL || secp == NULL || ed == NULL || length != SMIRK_PROOF_BYTES) return 0;
    if (memcmp(proof, secp, 33) != 0 || memcmp(proof + 33, ed, 32) != 0) return 0;
    ctx = smirk_context_create(&storage);
    if (ctx == NULL) return 0;
    valid = smirk_canonical_secp(ctx, secp) &&
        secp256k1_dleag_verify_ed25519_point(ctx, ed) == 1 &&
        secp256k1_dleag_size(252) == SMIRK_PROOF_BYTES &&
        secp256k1_ed25519_dleag_verify(ctx, proof, length) == 1;
    secp256k1_context_preallocated_destroy(ctx);
    return valid;
}

int smirk_basicswap_verify_otves(const unsigned char *ciphertext, size_t length,
    const unsigned char *signer, const unsigned char *encryption, const unsigned char *message) {
    smirk_context_storage storage;
    secp256k1_context *ctx;
    int valid;
    if (ciphertext == NULL || signer == NULL || encryption == NULL || message == NULL || length != SMIRK_CIPHERTEXT_BYTES) return 0;
    ctx = smirk_context_create(&storage);
    if (ctx == NULL) return 0;
    valid = smirk_canonical_secp(ctx, signer) && smirk_canonical_secp(ctx, encryption) &&
        ecdsaotves_enc_verify(ctx, signer, encryption, message, ciphertext) == 1;
    secp256k1_context_preallocated_destroy(ctx);
    return valid;
}
