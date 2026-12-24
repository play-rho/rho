# @play-rho/prettier-plugin-rho

Format [rho](https://github.com/play-rho/rho) source with
[prettier](https://prettier.io). The plugin is a thin client, never a second
formatter: its parser runs
[@play-rho/compiler](https://github.com/play-rho/rho)'s canonical formatter
and its printer emits exactly that text — the same bytes `rho fmt` writes,
byte for byte, and formatting the output again changes nothing.

## Install

```sh
npm install -D prettier @play-rho/prettier-plugin-rho
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this plugin depends on `@play-rho/compiler`, so the tarballs install
together in one npm command (the recipe lives in the root README's
[Packages section](../../README.md)).

## Configure

Name the plugin in your prettier config and `.rho` files format by
extension — through the prettier CLI, the editor integration, or both:

```json
{
  "plugins": ["@play-rho/prettier-plugin-rho"]
}
```

The plugin declares the `rho` language (extension `.rho`, editor language id
`rho`), so prettier infers the parser from the file's name and a
prettier-based editor formats rho documents with no per-file setting. The
plugin object itself is importable for programmatic use:

```js
import prettier from "prettier";
import rhoPlugin from "@play-rho/prettier-plugin-rho";

await prettier.format(source, { parser: "rho", plugins: [rhoPlugin] });
```

## Behavior

The canonical layout is the whole truth for a `.rho` file:

- **Parity** — the plugin's output is `rho fmt`'s, byte for byte. What you
  get here is what the CLI, the language server and the VS Code extension
  write; there is exactly one canonical form, wherever you meet it.
- **Fixpoint** — formatting the output again changes nothing (`fmt∘fmt` is
  `fmt`).
- **The comment law** — a file the formatter refuses comes back exactly as
  it arrived. That covers a program that does not parse and, most
  importantly, a comment the printer cannot place without moving it: like
  `rho fmt`, the plugin never drops or moves a comment it cannot stand
  behind. Prettier reports such a file as unchanged — the same verdict
  `rho fmt --check` prints.
- **No options to bend** — prettier's layout options (`printWidth`,
  `tabWidth`, `semi`, ...) get no vote: the formatter's own width and shape
  are fixed and shared with every other rho tool. `endOfLine` stays
  prettier's presentation call, converting line endings afterwards exactly
  as it would for any other language.

### With the rho VS Code extension

The [rho extension](https://github.com/play-rho/rho/tree/master/packages/vscode)
ships its own formatter through the language server. The two agree byte for
byte — both call the same canonical formatter — so a repository can use one
for `.rho` files or the other, or prettier for everything else and the
extension for rho, and the bytes never differ. Set `[rho]`'s
`editor.defaultFormatter` to whichever you want driving Shift+Alt+F.

## Development

From the repository root: `pnpm build` compiles the plugin (and its
compiler dependency) into `dist/`, `pnpm --filter @play-rho/prettier-plugin-rho
test` runs the suite — the fixpoint and parity contracts over every
`examples/` and `std/` `.rho` file through real prettier invocations, the
`rho fmt` CLI parity leg, the refusal-law fixtures, the boundary shapes
prettier's front end adds (range offsets, cursor mapping, `endOfLine` over a
refused file, the pragma options), and the markdown embedding surface.
