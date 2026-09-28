# rho — top-level build
#
# boot is the C seed compiler. Its sources land with B0.1 (see
# TODO.md); until then this tree is documentation + spec only and
# `make` refuses (exit 2) rather than pretending to build something.

.PHONY: all test clean

all:
	@echo "make: nothing to build yet -- boot sources land with B0.1 (TODO.md)" >&2; exit 2

test: all

clean:
	@true
