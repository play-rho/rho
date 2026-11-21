/* native153_consumer.c — THE AMD64 CALLEE-SAVED TWIN's consumer
 * (the dlnx smoke's register-harness leg): dlopen the rho-built
 * .so (argv[1]), resolve rho_burn, and pin the SysV callee-saved
 * INTEGER file — rbp, rbx, r12, r13, r14, r15 — around ONE call
 * into the library, all inside ONE self-contained asm block: the
 * block loads the patterns from memory, seats the argument,
 * performs the call, and reads the file back to memory, so the
 * proof never depends on the host compiler's own register
 * choices (every operand rides a memory constraint; the call's
 * target is staged through r11, a reg the clobber list already
 * owns). The warm-up call before the block runs the .so's
 * lazy-init lane, so the pinned call rides the steady-state
 * kernel. INTEGER FILE ONLY: SysV makes every xmm register
 * volatile (the Win64 ABI's xmm6-15 preservation is not this
 * platform's law), so pinning vector lanes would false-red on a
 * legal kernel — the platform's own ABI is the seat. The sum
 * check proves the allocator work was real while the file held.
 * "regs ok" + exit 0 is the smoke's expected pair; a drift
 * prints the register's name with got/want and exits 1.
 *
 * THE COMPILE LAW: build with -mno-red-zone (the smoke's cc line
 * carries it). The block performs a CALL from inside asm; a
 * compiler that keeps the SysV red zone may park live state in
 * the 128 bytes below rsp, where the call's own frame lands —
 * the first flight died at exactly that stomp (rc=132). With the
 * zone off, nothing lives below rsp and the call is the ABI's
 * own. */
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>

static int check64(const char *name, uint64_t got, uint64_t want) {
    if (got == want) {
        return 0;
    }
    printf("drift %s: got %016llx want %016llx\n", name,
           (unsigned long long)got, (unsigned long long)want);
    return 1;
}

int main(int argc, char **argv) {
    if (argc != 2) {
        fprintf(stderr, "usage: %s <lib.so>\n", argv[0]);
        return 2;
    }
    void *h = dlopen(argv[1], RTLD_NOW);
    if (h == NULL) {
        printf("dlopen: %s\n", dlerror());
        return 1;
    }
    long (*burn)(long) = (long (*)(long))dlsym(h, "rho_burn");
    if (burn == NULL) {
        printf("no rho_burn\n");
        return 1;
    }
    /* the warm-up: the lazy-init lane (the base-cell reload) and
     * the allocator's first touch run OUTSIDE the pinned window */
    long w = burn(4);
    if (w != 46) { /* 7i+1 for i in 0..4: 1+8+15+22 */
        printf("warm-up drift: %ld\n", w);
        return 1;
    }

    /* the patterns: every lane a distinct value */
    uint64_t p_bp = 0x0B1A2B3C4D5E6F70ULL;
    uint64_t p_bx = 0xA1B2C3D4E5F60718ULL;
    uint64_t p_12 = 0x1212121212121212ULL;
    uint64_t p_13 = 0x1313131313131313ULL;
    uint64_t p_14 = 0x1414141414141414ULL;
    uint64_t p_15 = 0x1515151515151515ULL;
    uint64_t o_bp, o_bx, o_12, o_13, o_14, o_15;
    uint64_t saved_bp;
    long n = 9;
    long ret = -1;

    asm volatile(
        /* stage the call target and the original rbp through
         * memory; r11 is the clobber list's own scratch */
        "movq   %[fn], %%r11\n\t"
        "movq   %%rbp, %[sbp]\n\t"
        /* pin the integer callee-saved file */
        "movq   %[pbp], %%rbp\n\t"
        "movq   %[pbx], %%rbx\n\t"
        "movq   %[p12], %%r12\n\t"
        "movq   %[p13], %%r13\n\t"
        "movq   %[p14], %%r14\n\t"
        "movq   %[p15], %%r15\n\t"
        /* the call: SysV arg0 in rdi, the ABI's 16-byte entry
         * alignment rides gcc's own statement-level rsp */
        "movq   %[arg], %%rdi\n\t"
        "call   *%%r11\n\t"
        /* read the file back */
        "movq   %%rax, %[ret]\n\t"
        "movq   %%rbp, %[obp]\n\t"
        "movq   %%rbx, %[obx]\n\t"
        "movq   %%r12, %[o12]\n\t"
        "movq   %%r13, %[o13]\n\t"
        "movq   %%r14, %[o14]\n\t"
        "movq   %%r15, %[o15]\n\t"
        /* restore the host frame's rbp from memory */
        "movq   %[sbp], %%rbp\n\t"
        : [ret] "=m"(ret), [sbp] "=m"(saved_bp),
          [obp] "=m"(o_bp), [obx] "=m"(o_bx), [o12] "=m"(o_12),
          [o13] "=m"(o_13), [o14] "=m"(o_14), [o15] "=m"(o_15)
        : [fn] "m"(burn), [arg] "m"(n), [pbp] "m"(p_bp),
          [pbx] "m"(p_bx), [p12] "m"(p_12), [p13] "m"(p_13),
          [p14] "m"(p_14), [p15] "m"(p_15)
        : "rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10",
          "r11", "rbx", "r12", "r13", "r14", "r15",
          "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5",
          "xmm6", "xmm7", "cc", "memory");

    int bad = 0;
    bad |= check64("rbp", o_bp, p_bp);
    bad |= check64("rbx", o_bx, p_bx);
    bad |= check64("r12", o_12, p_12);
    bad |= check64("r13", o_13, p_13);
    bad |= check64("r14", o_14, p_14);
    bad |= check64("r15", o_15, p_15);
    if (ret != 261) { /* 7i+1 for i in 0..9: 7*36+9 */
        printf("burn drift: %ld\n", ret);
        bad = 1;
    }
    if (bad != 0) {
        return 1;
    }
    printf("regs ok\n");
    return 0;
}
