// Splice edit: replace the closure block inside emitRhoStrConcatNBody with a
// shared context + delegation to the module-level formatting functions.
import fs from "node:fs";

const path = process.argv[2];
const src = fs.readFileSync(path, "utf8");
const lines = src.split("\n");

const startAnchor = "  // digits(+sign) of the word in `src` (signed like rho_fmt_i32/rho_fmt_i64,";
const endAnchor = "  const digitKind = (kind: InterpPieceKind): { wide: boolean; signed: boolean } => {";

let start = -1;
let end = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i] === startAnchor && start === -1) start = i;
  if (lines[i] === endAnchor && start !== -1 && end === -1) end = i;
}
if (start === -1 || end === -1 || end <= start) {
  console.error("anchors not found", start, end);
  process.exit(1);
}

const replacement = `  // The piece-formatting laws live at module level over a context: this body
  // and the scalar-append helpers (rho_str_concat_char and friends) share
  // them byte for byte.
  const fmt: ConcatFormatCtx = {
    w,
    get,
    set,
    konst,
    ptrL,
    offL,
    lenL,
    cpL,
    scratchL,
    mag32L,
    q32L,
    mag64L,
    q64L,
  };
`;

const out = [...lines.slice(0, start), ...replacement.split("\n"), ...lines.slice(end)];
fs.writeFileSync(path, out.join("\n"));
console.log("spliced lines", start + 1, "to", end, "->", out.length, "total");
