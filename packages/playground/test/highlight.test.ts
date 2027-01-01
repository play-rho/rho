import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { escapeHtml, highlightToHtml, tokenSpansOf, type TokenSpan } from "../src/highlight.js";

/** The plain text behind the highlighting spans. */
function textOf(html: string): string {
  return html
    .replace(/<\/?span[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** CSS classes of the highlighted spans, in order. */
function classesOf(html: string): string[] {
  return [...html.matchAll(/<span class="tok-([a-z])">/g)].map((m) => m[1]!);
}

describe("highlightToHtml", () => {
  const source = [
    "// a comment with <markup> & \"quotes\"",
    "fn area(r: i32) -> i32 {",
    "  let label = \"fn // not a keyword\";",
    "  if r > 0 { 3 * r * r } else { -1 }",
    "}",
    "",
  ].join("\n");

  it("reproduces the source exactly once the tags are stripped", () => {
    assert.equal(textOf(highlightToHtml(api, source)), source);
    assert.equal(textOf(highlightToHtml(api, "")), "");
    assert.equal(textOf(highlightToHtml(api, "let broken = '")), "let broken = '");
  });

  it("colors keywords, types, numbers, strings, calls and comments", () => {
    const html = highlightToHtml(api, source);
    assert.match(html, /<span class="tok-m">\/\/ a comment with &lt;markup&gt; &amp; "quotes"<\/span>/);
    assert.match(html, /<span class="tok-k">fn<\/span> <span class="tok-f">area<\/span>/);
    assert.match(html, /<span class="tok-k">let<\/span>/);
    assert.match(html, /<span class="tok-t">i32<\/span>/);
    assert.match(
      html,
      /<span class="tok-c">if<\/span> r &gt; <span class="tok-n">0<\/span> \{ <span class="tok-n">3<\/span> \* r \* r \} <span class="tok-c">else<\/span> \{ -<span class="tok-n">1<\/span> \}/,
    );
    assert.match(html, /<span class="tok-n">3<\/span>/);
    assert.match(html, /<span class="tok-s">"fn \/\/ not a keyword"<\/span>/);
    // Variant and type names are capitalized, so they read as types; `self` is a keyword.
    assert.deepEqual(
      classesOf(highlightToHtml(api, "Some(1) Ok(x) Weak[Node] self.x true")),
      ["t", "n", "t", "t", "t", "k", "b"],
    );
    // A lowercase name right before a call's parenthesis is the function.
    assert.deepEqual(classesOf(highlightToHtml(api, "fib(n - 1) + make()")), ["f", "n", "f"]);
  });

  it("never colors text inside string and character literals", () => {
    const html = highlightToHtml(api, `let s = "fn struct // /*";\nlet c = '/';\nlet n = 1; // fn\n`);
    assert.doesNotMatch(html, /tok-[a-z]">fn struct/m);
    // let, string, let, char, let, number, comment: nothing inside the literals is colored.
    assert.equal(classesOf(html).join(""), "ksksknm");
  });

  it("colors a raw triple-quoted string as one string span, its lines included", () => {
    const source = `let s = """\n  fn // not a keyword\n  "quoted"\n  """;\nlet t = """x""";\n`;
    const html = highlightToHtml(api, source);
    assert.doesNotMatch(html, /tok-[a-z]">fn/m);
    // let, string (the whole multi-line literal), let, string.
    assert.equal(classesOf(html).join(""), "ksks");
    // The multi-line literal's text is intact inside the one span, quotes included.
    assert.match(html, /<span class="tok-s">"""\n  fn \/\/ not a keyword\n  "quoted"\n  """<\/span>/);
  });

  it("escapes HTML-significant characters", () => {
    assert.equal(escapeHtml(`<a href="x"> & b</a>`), `&lt;a href="x"&gt; &amp; b&lt;/a&gt;`);
    assert.equal(escapeHtml("a < b && c > d"), "a &lt; b &amp;&amp; c &gt; d");
  });
});

describe("tokenSpansOf", () => {
  /** A span reduced to the source text it covers, with its class. */
  const rowsOf = (source: string, spans: readonly TokenSpan[]) =>
    spans.map((span) => ({ text: source.slice(span.start, span.end), cls: span.cls }));

  it("classifies the token kinds at the span layer the HTML renderer builds on", () => {
    const source = 'fn area(r: i32) -> i32 {\n  let s = "txt";\n  if r > 0 { true } else { false }\n}';
    const spans = tokenSpansOf(api, source);
    // The classified rows, in source order: declaration keyword, call
    // spelling, builtin type, string, control keyword, number, boolean.
    const classified = rowsOf(source, spans).filter((row) => row.cls !== undefined);
    assert.deepEqual(classified, [
      { text: "fn", cls: "k" },
      { text: "area", cls: "f" },
      { text: "i32", cls: "t" },
      { text: "i32", cls: "t" },
      { text: "let", cls: "k" },
      { text: '"txt"', cls: "s" },
      { text: "if", cls: "c" },
      { text: "0", cls: "n" },
      { text: "true", cls: "b" },
      { text: "else", cls: "c" },
      { text: "false", cls: "b" },
    ]);
    // Plain punctuation and ordinary identifiers carry no class at all.
    assert.deepEqual(
      rowsOf(source, spans).filter((row) => row.cls === undefined).map((row) => row.text),
      ["(", "r", ":", ")", "->", "{", "s", "=", ";", "r", ">", "{", "}", "{", "}", "}"],
    );
  });

  it("comments ride their own markup class, merged into the token order", () => {
    const source = "fn f() {\n  // edge\n}\n";
    const spans = tokenSpansOf(api, source);
    const comments = spans.filter((span) => span.cls === "m");
    assert.equal(comments.length, 1);
    assert.equal(source.slice(comments[0]!.start, comments[0]!.end), "// edge");
    // Sorted across the two sources of spans (tokens, then comments).
    for (let i = 1; i < spans.length; i++) {
      assert.ok(spans[i - 1]!.start <= spans[i]!.start, "spans are sorted");
    }
  });

  it("the spans tile the source with the gap text: an unterminated literal stays plain", () => {
    for (const source of [
      'fn area(r: i32) -> i32 {\n  let s = "txt";\n}\n',
      "let broken = '",
      'let s = "fn // not a keyword";\n',
    ]) {
      const spans = tokenSpansOf(api, source);
      let cursor = 0;
      for (const span of spans) {
        assert.ok(span.start >= cursor, "spans never overlap and stay sorted");
        assert.ok(span.end <= source.length, "a span never reaches past the source");
        cursor = span.end;
      }
    }
    // The unterminated literal's stray quote still lands IN a span — the
    // lexer recovers it as a character literal — so the renderer's gap
    // slices cover only true whitespace here.
    const broken = "let broken = '";
    const quoteAt = broken.indexOf("'");
    const covering = tokenSpansOf(api, broken).filter((span) => span.start <= quoteAt && quoteAt < span.end);
    assert.equal(covering.length, 1, "the stray quote is inside exactly one span");
    assert.equal(covering[0]!.cls, "s", "the recovered quote reads as a character literal");
  });

  it("an empty source answers no spans", () => {
    assert.deepEqual(tokenSpansOf(api, ""), []);
  });
});
