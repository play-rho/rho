# rho — top-level build
#
# boot is the C seed compiler. Everything else is built by boot.

CC      := clang
CFLAGS  := -std=c11 -O2 -Wall -Wextra -Werror -Wno-unused-parameter
BUILD   := build

BOOT_SRC := $(wildcard boot/src/*.c)
BOOT_OBJ := $(patsubst boot/src/%.c,$(BUILD)/%.o,$(BOOT_SRC))
BOOT_HDR := $(wildcard boot/include/*.h)

.PHONY: all test selftest clean

all: $(BUILD)/rho

$(BUILD)/rho: $(BOOT_OBJ)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -o $@ $(BOOT_OBJ)

$(BUILD)/%.o: boot/src/%.c $(BOOT_HDR)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Iboot/include -c -o $@ $<

selftest: $(BUILD)/rho
	./$(BUILD)/rho --selftest

test: selftest
	@echo "suites: wire in B8/B9"
	@true

clean:
	rm -rf $(BUILD)
