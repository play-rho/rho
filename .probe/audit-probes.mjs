// Adversarial audit probes — discover ACTUAL compiler behavior before tests are written.
// Every line prints what the real pipeline does; nothing here asserts the world should
// be otherwise. Usage: node .probe/audit-probes.mjs [section]
import { tokenize, unescapeCharLiteral, unescapeStringLiteral, check, compile, formatResult, instantiateRho, RhoExit, RhoOOM } from "../packages/compiler/dist/src/index.js";

const sec = process.argv[2] ?? "all";
const want = (s) => sec === "all" || sec === s;

// ---------- helpers ----------
function diag(src, opts) {
  const res = check(src, opts);
  return { ok: res.ok, msgs: res.diagnostics.map((d) => d.message) };
}
async function run(src, { stdin } = {}) {
  const res = compile(src);
  if (!res.ok) return { compileErr: res.diagnostics.map((d) => d.message) };
  if (!res.rcVerify?.ok) return { rcErr: res.rcVerify.diagnostics?.map((d) => d.message ?? String(d)) };
  let out = "";
  let oom = false;
  const instance = await instantiateRho(res.wasm.slice(), (t, fd) => { if (fd === 1) out += t; }, stdin ? makeReader(stdin) : undefined);
  const value = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { value, live, out };
}
function makeReader(text) {
  const enc = new TextEncoder();
  const chunks = text.length ? [enc.encode(text)] : [];
  let i = 0;
  return () => (i < chunks.length ? chunks[i++] : null);
}
const show = (x) => JSON.stringify(x);

// ---------- LEXER ----------
if (want("lexer")) {
  console.log("== LEXER ==");
  const lex = (src) => {
    const { tokens, diagnostics } = tokenize(src);
    return { diags: diagnostics.map((d) => d.message), toks: tokens.filter(t => t.kind !== "Eof").map(t => `${t.kind}:${show(t.text)}`) };
  };
  const nul = String.fromCharCode(0);
  const c01 = String.fromCharCode(1);
  console.log("L1 raw NUL in string      ", show(lex(`"a${nul}b"`)));
  console.log("L2 raw 0x01 in string     ", show(lex(`"a${c01}b"`)));
  console.log("L3 raw NUL in comment     ", show(lex(`// c${nul}c\nlet x = 1;`)));
  console.log("L4 raw 0x01 in comment    ", show(lex(`/* c${c01}c */ let x = 1;`)));
  console.log("L5 unicode ident          ", show(lex("let héllo = 1;")));
  console.log("L6 unicode string ok      ", show(lex('let s = "héllo";')));
  console.log("L7 char escapes           ", show(lex(`'\\0' '\\x41' '\\'' '\\\\'`)));
  console.log("L8 unknown char escape    ", show(lex(`'\\q'`)));
  console.log("L9 empty char literal     ", show(lex(`''`)));
  console.log("L10 multi-char literal    ", show(lex(`'ab'`)));
  console.log("L11 non-ascii char literal", show(lex(`'é'`)));
  console.log("L12 1__2                  ", show(lex("1__2")));
  console.log("L13 1_                    ", show(lex("1_")));
  console.log("L14 0x_FF                 ", show(lex("0x_FF")));
  console.log("L15 _1 as ident           ", show(lex("_1")));
  console.log("L16 1_000 ok              ", show(lex("1_000")));
  console.log("L17 0x alone              ", show(lex("0x")));
  console.log("L18 0b alone              ", show(lex("let x = 0b;")));
  console.log("L19 \\x00 escape in string ", show(lex('"a\\x00b"')));
  console.log("L20 \\xNN high (UTF-8 law) ", show(lex('"\\xFF"')));
  console.log("L21 bare quote then EOF   ", show(lex('"abc')));
}

// ---------- PARSER RECOVERY ----------