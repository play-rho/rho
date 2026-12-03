# rho — top-level build
#
# boot is the C seed compiler. clang, C11, -Wall -Wextra -Werror;
# `make test` is the gate and grows with the waves (TODO.md).

CC      := clang
CFLAGS  := -std=c11 -O2 -Wall -Wextra -Werror -Wshadow -Wdouble-promotion
BUILD   := build

BOOT_SRC := $(wildcard boot/src/*.c)
BOOT_OBJ := $(patsubst boot/src/%.c,$(BUILD)/%.o,$(BOOT_SRC))
BOOT_HDR := $(wildcard boot/include/*.h)

.PHONY: all test selftest clean

all: $(BUILD)/rho $(BUILD)/rho-self $(BUILD)/rho-pkg

# the embedded compiler generation for the editor plugins (E1.2):
# the self compiler built by boot (the mirror), one wasm module
packages/prettier-plugin-rho/rho.wasm: $(BUILD)/rho $(wildcard libs/compiler/*.rho libs/compiler/*/*.rho libs/compiler/*/*/*.rho std/*/*.rho)
	./$(BUILD)/rho build libs/compiler/zz_selfcli.rho -g -o $@

# the rho-pkg binary alias (Phase P): rho-pkg <verb> == rho pkg <verb>
$(BUILD)/rho-pkg: $(BUILD)/rho
	ln -sf rho $@

$(BUILD)/rho: $(BOOT_OBJ)
	@mkdir -p $(BUILD) $(BUILD)/inc
	$(CC) $(CFLAGS) -o $@ $(BOOT_OBJ)

# rho-self (H1.22): the self-hosted compiler's channel — a thin
# shim over the ONE runner law (tools/selfcli_run.sh, W.runner
# cuts 1+2): RHO_SELF_RUNNER picks the road (wasmtime default over
# the cached module below; native rides the parked child; interp
# keeps the historical shared-file + lock channel)
$(BUILD)/rho-self: $(BUILD)/rho tools/selfcli_run.sh libs/compiler/zz_selfcli.rho
	@mkdir -p $(BUILD)
	@printf '#!/bin/sh\nexec sh "%s/tools/selfcli_run.sh" "$$@"\n' "$(CURDIR)" > $@
	@chmod +x $@

# the cached self module (W.runner cut 2): the whole self compiler
# compiled once by boot, reused by every wasmtime-road invocation
# (the wrapper re-mints when a source moves — its own find -newer
# staleness law; this target is the explicit make form of the same
# law)
$(BUILD)/selfcli.wasm: $(BUILD)/rho $(wildcard libs/compiler/*.rho libs/compiler/*/*.rho libs/compiler/*/*/*.rho std/*/*.rho)
	@mkdir -p $(BUILD)
	./$(BUILD)/rho build libs/compiler/zz_selfcli.rho -o $@

$(BUILD)/%.o: boot/src/%.c $(BOOT_HDR)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Iboot/include -c -o $@ $<

selftest: $(BUILD)/rho
	./$(BUILD)/rho --selftest

test: $(BUILD)/rho
	./tools/gate.sh

clean:
# build/ring is the native child's park (native_ring.sh's cache:
# a >4h interpreted artifact, reused by the ring's --skip-child
# CI form), build/inc is the incremental mint's store, and
# build/ck is the check-cache store (check-cache.md §5's own
# cache law, made true here — the find missed it, so every clean
# took the ck store while the doc said it stayed; the mint's own
# store-directory law re-creates it either way, session 104) —
# clean rebuilds the toolchain, it does not burn the caches
	@mkdir -p $(BUILD)
	@find $(BUILD) -mindepth 1 -maxdepth 1 -not -name ring -not -name inc -not -name ck -exec rm -rf {} +
