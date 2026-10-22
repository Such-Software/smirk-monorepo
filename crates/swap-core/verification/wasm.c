/* Freestanding target callbacks never import host I/O or entropy. */
void secp256k1_default_illegal_callback_fn(const char *message, void *data) {
    (void)message; (void)data; __builtin_trap();
}
void secp256k1_default_error_callback_fn(const char *message, void *data) {
    (void)message; (void)data; __builtin_trap();
}

#include <stddef.h>
size_t smirk_basicswap_strlen(const char *text) {
    size_t length = 0;
    while (text[length] != 0) ++length;
    return length;
}
