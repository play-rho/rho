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

# rho-self (H1.22): the self-hosted compiler behind boot's
# interpreter — verbs run/test over one request file (the language
# has no argv; the wrapper IS the CLI shim). The request write
# rides the selfcli lock: exactly one writer of build/selfcli.txt
# at a time (tools/selfcli_lock.sh — the sessions-38/49/51 law,
# structural now)
$(BUILD)/rho-self: $(BUILD)/rho libs/compiler/zz_selfcli.rho
	@mkdir -p $(BUILD)
	@printf '#!/bin/sh\nROOT=$$(cd "$$(dirname "$$0")/.." && pwd)\n# F5: the face flags answer before the channel wakes\ncase "$$1" in\n  --help|-h) echo "usage: rho-self <file.rho> [flags] (the self-hosted channel; rho build --target is the user seat)"; exit 0;;\n  --version|-V) echo "rho-self 0.4.0-dev (the internal channel)"; exit 0;;\nesac\n# one writer at a time: the request channel is shared global state\n. "$$ROOT/tools/selfcli_lock.sh"\nselfcli_acquire\n{ printf "%%s\\n" "$$1"; shift; for p in "$$@"; do case "$$p" in -g) printf "FLAGS:g\\n";; --emit-wat|-w) printf "FLAGS:w\\n";; --set=*) printf "SET:%%s\\n" "$${p#--set=}";; --export=*) printf "EXPORT:%%s\\n" "$${p#--export=}";; --target=*) printf "TARGET:%%s\\n" "$${p#--target=}";; --dylib=*) printf "DYLIB:%%s\\n" "$${p#--dylib=}";; --system-dylib=*) printf "SYSTEMDYN:%%s\\n" "$${p#--system-dylib=}";; --static=*) printf "STATIC:%%s\\n" "$${p#--static=}";; --debug) printf "DEBUG:1\\n";; --no-warn) printf "FLAGS:q\\n";; *) printf "%%s\\n" "$$p";; esac; done; } > "$$ROOT/build/selfcli.txt"\n# run without exec so every exit path releases the lock\n"$$ROOT/build/rho" run "$$ROOT/libs/compiler/zz_selfcli.rho"\nrc=$$?\nselfcli_release\nexit $$rc\n' > $@
	@chmod +x $@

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
