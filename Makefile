# rho — top-level build
#
# boot is the C seed compiler. clang, C11, -Wall -Wextra -Werror;
# `make test` is the gate and grows with the waves (TODO.md).

CC      := clang
CFLAGS  := -std=c11 -O2 -Wall -Wextra -Werror
BUILD   := build

BOOT_SRC := $(wildcard boot/src/*.c)
BOOT_OBJ := $(patsubst boot/src/%.c,$(BUILD)/%.o,$(BOOT_SRC))
BOOT_HDR := $(wildcard boot/include/*.h)

.PHONY: all test selftest clean

all: $(BUILD)/rho $(BUILD)/rho-self $(BUILD)/rho-pkg


# the rho-pkg binary alias (Phase P): rho-pkg <verb> == rho pkg <verb>
$(BUILD)/rho-pkg: $(BUILD)/rho
	ln -sf rho $@

$(BUILD)/rho: $(BOOT_OBJ)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -o $@ $(BOOT_OBJ)

# rho-self (H1.22): the self-hosted compiler behind boot's
# interpreter — verbs run/test over one request file (the language
# has no argv; the wrapper IS the CLI shim)
$(BUILD)/rho-self: $(BUILD)/rho libs/compiler/zz_selfcli.rho
	@mkdir -p $(BUILD)
	@printf '#!/bin/sh\nROOT=$$(cd "$$(dirname "$$0")/.." && pwd)\n{ printf "%%s\\n" "$$1"; shift; for p in "$$@"; do case "$$p" in -g) printf "FLAGS:g\\n";; --emit-wat|-w) printf "FLAGS:w\\n";; --set=*) printf "SET:%%s\\n" "$${p#--set=}";; *) printf "%%s\\n" "$$p";; esac; done; } > "$$ROOT/build/selfcli.txt"\nexec "$$ROOT/build/rho" run "$$ROOT/libs/compiler/zz_selfcli.rho"\n' > $@
	@chmod +x $@

$(BUILD)/%.o: boot/src/%.c $(BOOT_HDR)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Iboot/include -c -o $@ $<

selftest: $(BUILD)/rho
	./$(BUILD)/rho --selftest

test: $(BUILD)/rho
	./tools/gate.sh

clean:
	rm -rf $(BUILD)
