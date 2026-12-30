#include <stddef.h>
#include <stdint.h>

#if defined(__wasm__) || defined(__wasm32__)
extern unsigned int blood_alloc(unsigned int size, unsigned int align);
extern void blood_free(unsigned int ptr, unsigned int size);
#else
#include <stdlib.h>
#endif

/* Minimal freestanding error-message slot and output buffer bridge for flatline.sim.wasm. */
#define FLATLINE_SIM_ERR_CAP 1024u

static unsigned char g_last_err_buf[FLATLINE_SIM_ERR_CAP];
static unsigned int g_last_err_len = 0u;

void flatline_sim_err_clear(void) {
    g_last_err_len = 0u;
}

void flatline_sim_err_set(const unsigned char *ptr, size_t len) {
    if (ptr == 0 || len == 0u) {
        g_last_err_len = 0u;
        return;
    }
    unsigned int n = len > (size_t)FLATLINE_SIM_ERR_CAP ? FLATLINE_SIM_ERR_CAP : (unsigned int)len;
    for (unsigned int i = 0u; i < n; ++i) {
        g_last_err_buf[i] = ptr[i];
    }
    g_last_err_len = n;
}

unsigned int flatline_sim_err_len(void) {
    return g_last_err_len;
}

unsigned int flatline_sim_err_copy(unsigned char *dst, size_t cap) {
    if (dst == 0 || cap == 0u || g_last_err_len == 0u) {
        return 0u;
    }
    unsigned int n = (size_t)g_last_err_len > cap ? (unsigned int)cap : g_last_err_len;
    for (unsigned int i = 0u; i < n; ++i) {
        dst[i] = g_last_err_buf[i];
    }
    return n;
}

uint64_t flatline_sim_buf_alloc(uint32_t size) {
    if (size == 0u) {
        return 0u;
    }
#if defined(__wasm__) || defined(__wasm32__)
    return (uint64_t)blood_alloc(size, 1u);
#else
    return (uint64_t)(uintptr_t)malloc((size_t)size);
#endif
}

void flatline_sim_buf_free(uint32_t ptr, uint32_t size) {
    if (ptr == 0u) {
        return;
    }
#if defined(__wasm__) || defined(__wasm32__)
    blood_free(ptr, size);
#else
    (void)ptr;
    (void)size;
#endif
}
