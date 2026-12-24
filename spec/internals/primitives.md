# The runtime primitives (contributor reference)

The snake_case functions the emitter's vocabulary is written in — the names
the runtime's own exports (`rho_array_new`, `rho_str_len`, …) answer to.
They are the runtime layer's vocabulary, not the language's, and nothing
about a name, a route, a directory or a filename resolves one: the
capability boundary is the compiler's own reserved intrinsic module
`core/raw` and nothing else.

The law has three tiers. The container and text twins (`str_len`,
`array_push`, …) have a user-surface twin each — the camelCase builtin
method — so the bare spelling refuses at every site, the standard library's
own files included, with the twin named (E0205); a std unit calls `a.push(v)`
exactly the way a user program does. The raw implementation vocabulary
(`raw_load32`, `rho_alloc`, `raw_trap`, …) has no user-surface twin; it
resolves only at the intrinsic module's own sites — an `import "core/raw"`
compile, project or single file alike — and refuses everywhere else with
the import named as the only door (E0205). The public builtin families —
the atomics (`atomic_add_i32`, …) and the memory statistics
(`mem_stats_live_objects`, …) — are documented builtins, callable bare in
any source; the atomics' gate is the build's `threads` feature alone
(E0213, the same voice the SIMD surface answers). spec/style.md states the
naming law this enforces: user-visible names are camelCase or PascalCase;
snake_case belongs to the runtime primitives and is never user-visible.

The eight visible builtins (`print`, `println`, `eprint`, `eprintln`,
`readLine`, `assert`, `debug_assert`, `unreachable`) are the language's own
I/O and checking vocabulary — camelCase or law words — and resolve in every
file. Beside them the public builtin families resolve bare in every source:
the threads tier's 21 atomic operations (the build's `threads` feature the
one gate, E0213) and the 7 memory statistics readers, `rho doc --builtins`
documenting all three groups together.

Four rows carry the `(sugar)` mark: the collection constructors left the
bare-spelling surface entirely (the pre-release carried no deprecations, so
`array_new()`, `map_new()`, `set_new()` and `bytes_new()` were removed with
the lint that warned on them — no std file spells them anymore). The row's
first column is the constructor sugar itself; the runtime export answers to
the sugar's lowering, and no snake spelling resolves anywhere.

## The table

| Primitive | Lowers to | User surface |
| --- | --- | --- |
| `str_len(s)` | `rho_str_len` | `s.len()` |
| `str_chars(s)` | `rho_str_chars` | `s.chars()` |
| `str_char_at(s, i)` | `rho_str_char_at` | `s.charAt(i)` |
| `str_chars_count(s)` | `rho_str_chars_count` | `s.charsCount()` |
| `str_byte_at(s, i)` | `rho_str_byte_at` | `s.byteAt(i)` |
| `str_slice_bytes(s, a, b)` | `rho_str_slice_bytes` | `s.sliceBytes(a, b)` |
| `str_char_index_at(s, b)` | `rho_str_char_index_at` | `s.charIndexAt(b)` |
| `str_from_bytes(b)` | `rho_str_from_bytes` | `string.fromBytes(b)` |
| `str_from_bytes_lossy(b)` | `rho_str_from_bytes` (lossy flag) | `string.fromBytesLossy(b)` |
| `str_into_bytes(s)` | `rho_str_into_bytes` | `string.intoBytes(s)` or `s.intoBytes()` |
| `Array.new[T]()` (sugar) | `rho_array_new` | `Array.new[T]()` |
| `array_new_cap[T](n)` | `rho_array_new_cap` | `Array.new[T](capacity)` |
| `array_new_fill[T](n, v)` | `rho_array_new_cap` + stores | `Array.new[T](count, fill)` |
| `array_new_tabulate[T](n, f)` | `rho_array_new_cap` + calls | `Array.new[T](count, fn(i) => …)` |
| `array_push(a, v)` | `rho_array_push` | `a.push(v)` |
| `array_pop(a)` | `rho_array_pop` | `a.pop()` |
| `array_get(a, i)` | `rho_array_get` | `a.get(i)` (or `a[i]`) |
| `array_set(a, i, v)` | `rho_array_set` | `a.set(i, v)` (or `a[i] = v`) |
| `array_len(a)` | `rho_array_len` | `a.len()` |
| `Bytes.new()` (sugar) | `rho_bytes_new` | `Bytes.new()` |
| `bytes_new_cap(n)` | `rho_bytes_new_cap` | `Bytes.new(capacity)` |
| `bytes_new_fill(n, v)` | `rho_bytes_new_fill` | `Bytes.new(count, fill)` |
| `bytes_push(b, v)` | `rho_bytes_push` | `b.push(v)` |
| `bytes_get(b, i)` | `rho_bytes_get` | `b.get(i)` (or `b[i]`) |
| `bytes_set(b, i, v)` | `rho_bytes_set` | `b.set(i, v)` (or `b[i] = v`) |
| `bytes_len(b)` | `rho_bytes_len` | `b.len()` |
| `Map.new[K, V]()` (sugar) | `rho_map_new` | `Map.new[K, V]()` |
| `map_new_cap[K, V](n)` | `rho_map_new_cap` | `Map.new[K, V](capacity)` |
| `map_set(m, k, v)` | `rho_map_set` | `m.set(k, v)` |
| `map_get(m, k)` | `rho_map_get` | `m.get(k)` |
| `map_get_or(m, k, d)` | `rho_map_get` + branch | `m.getOr(k, d)` |
| `map_has(m, k)` | `rho_map_has` | `m.has(k)` |
| `map_len(m)` | `rho_map_len` | `m.len()` |
| `map_remove(m, k)` | `rho_map_remove` | `m.remove(k)` |
| `map_keys(m)` | `rho_map_keys` | `m.keys()` |
| `map_values(m)` | `rho_map_values` | `m.values()` |
| `Set.new[T]()` (sugar) | `rho_set_new` | `Set.new[T]()` |
| `set_new_cap[T](n)` | `rho_set_new_cap` | `Set.new[T](capacity)` |
| `set_add(s, v)` | `rho_set_add` | `s.add(v)` |
| `set_has(s, v)` | `rho_set_has` | `s.has(v)` |
| `set_len(s)` | `rho_set_len` | `s.len()` |
| `set_remove(s, v)` | `rho_set_remove` | `s.remove(v)` |
| `weak_new(v)` | `rho_weak_new` | `Weak.new(v)` |
| `weak_upgrade(w)` | `rho_weak_upgrade` | `w.upgrade()` |
| `f64_from_bits(b)` | `f64.reinterpret` | `f64.fromBits(b)` |
| `f32_from_bits(b)` | `f32.reinterpret` | `f32.fromBits(b)` |

The method surfaces, constructor sugar and statics above are the documented
language — the compiler's `builtins-doc` tables carry them
(`rho doc --builtins`, the website's API reference, the editors' hovers),
and the runtime's own export names live in the ABI
(`spec/internals/abi.md`, the module boundary). No file spells the bare
container twins anymore — the standard library's own units call the builtin
methods like any user program — and the four bare constructor spellings
were removed outright, the name refusing everywhere with the sugar named.

## The weak-reference type

`Weak[T]` is the type's only spelling — PascalCase like every other type.
The lowercase `weak[T]` form refuses with a pointed error naming `Weak[T]`.
`Weak.new(v)` takes the heap value; `w.upgrade()` answers `Option[T]` —
`Some` of the object while its strong count is positive, `None` after the
last strong reference dropped. The memory-model law (the weak count in the
object header, the drop timing) is `spec/internals/memory.md`'s; the cycle
lint's remedy text (W0206) names this surface.

## core.builtins — the method surface in rho

The rho source that states what the method surfaces above compute — and the
census classifying every spelling as rho-expressible or
intrinsic-requiring — lives at `packages/core/builtins/mod.rho` and
`spec/internals/core-builtins.md`. The module rides the compiler embedded
and loads into every compile; a project whose manifest says `std = false`
keeps the whole surface, because this layer is core, not std.

## core/raw — the intrinsic module

The raw implementation vocabulary's one door is the compiler's reserved
intrinsic module: `import "core/raw";` resolves inside the compiler — no
manifest entry, no dependency, no file on disk — in a manifest project and
a manifest-less single file alike, and the import root is never a package
route (no `[dependencies]` entry or directory can answer or shadow it).
The module's source lives at `packages/core/raw/mod.rho`, rides the
compiler embedded beside core.builtins, and wraps the raw vocabulary in
named functions: the address group (`load32`/`store32`/`memSize`/`memGrow`
and the 8/64-bit twins), the WASI seam's `bytesPtr`, the trap vocabulary
(`trap`), the panic hook's fire helpers (`stringFrom`, `callHook`), the
allocator entries (`alloc`, `rawAlloc`, `dup`, `drop`), the process seam's
exit handoff (`rawExit`, the compiler-recognized boundary the cleanup laws
key on), and the container/text primitives without a builtin-method twin.
The wrappers are the implementer territory — the runtime core, the
bootstrap allocator and the seam units are their callers — and a user
program that needs one raw operation imports the module and calls it
qualified (`raw.load32(raw.bytesPtr(buf))`).
