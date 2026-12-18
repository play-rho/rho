/**
 * A small unified-diff generator for `rho fmt --diff`: what the formatter
 * would change, shown as one GNU-shaped unified diff per file — `---`/`+++`
 * headers carrying the file's display label, `@@ -a,b +c,d @@` hunk headers
 * (the `,b`/`,d` counts omitted when 1, the GNU habit), three lines of
 * context, and the `\ No newline at end of file` marker right after a side's
 * final line when that side's text lacks the trailing newline. The text is
 * line-based: an LCS over the two sides' lines, so identical files yield the
 * empty string and a rewritten file yields hunks `patch` or
 * `git apply -p0` could replay.
 */

/** One side's text, split: the lines without their newlines, and whether every line is newline-terminated. */
interface Side {
  lines: string[];
  newlineEnded: boolean;
}

/** Split source text into lines, remembering whether the last one is newline-terminated. */
function splitLines(text: string): Side {
  if (text === "") return { lines: [], newlineEnded: true };
  const lines = text.split("\n");
  const newlineEnded = lines[lines.length - 1] === "";
  if (newlineEnded) lines.pop();
  return { lines, newlineEnded };
}

const NO_NEWLINE = "\\ No newline at end of file";

/**
 * The unified diff of `oldText` against `newText`, labeled `label` — the
 * empty string when the texts are already equal (so a caller can print the
 * diff unconditionally and print nothing for a clean file).
 */
export function unifiedDiff(oldText: string, newText: string, label: string): string {
  if (oldText === newText) return "";
  const from = splitLines(oldText);
  const to = splitLines(newText);

  // The LCS table: rows[a][b] = the common-subsequence length of the first a
  // lines of `from` and the first b lines of `to`. Filled bottom-up, then
  // walked forwards to read one best edit script off it.
  const rows: Uint32Array[] = [];
  for (let a = 0; a <= from.lines.length; a++) {
    rows.push(new Uint32Array(to.lines.length + 1));
  }
  for (let a = from.lines.length - 1; a >= 0; a--) {
    const row = rows[a]!;
    const below = rows[a + 1]!;
    for (let b = to.lines.length - 1; b >= 0; b--) {
      row[b] = from.lines[a] === to.lines[b] ? below[b + 1]! + 1 : Math.max(below[b]!, row[b + 1]!);
    }
  }

  enum Op {
    same,
    del,
    add,
  }
  const ops: Op[] = [];
  let a = 0;
  let b = 0;
  while (a < from.lines.length && b < to.lines.length) {
    if (from.lines[a] === to.lines[b]) {
      ops.push(Op.same);
      a++;
      b++;
    } else if (rows[a + 1]![b]! >= rows[a]![b + 1]!) {
      ops.push(Op.del);
      a++;
    } else {
      ops.push(Op.add);
      b++;
    }
  }
  while (a < from.lines.length) {
    ops.push(Op.del);
    a++;
  }
  while (b < to.lines.length) {
    ops.push(Op.add);
    b++;
  }

  // Group the script into hunks: each maximal run of changes plus up to
  // CONTEXT equal lines on each side, runs whose separating context would
  // overlap (or touch) merged into one hunk — the shape GNU diff emits.
  const CONTEXT = 3;
  interface Hunk {
    start: number;
    end: number;
  }
  const hunks: Hunk[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i] === Op.same) continue;
    const start = i;
    while (i < ops.length && ops[i] !== Op.same) i++;
    const last = hunks[hunks.length - 1];
    if (last !== undefined && start - last.end <= 2 * CONTEXT) last.end = i;
    else hunks.push({ start, end: i });
  }

  const out: string[] = [];
  for (const hunk of hunks) {
    const start = Math.max(0, hunk.start - CONTEXT);
    const end = Math.min(ops.length, hunk.end + CONTEXT);

    // The hunk's line numbers: the counts come off the hunk's own body; the
    // starts are the lines consumed before `start` on each side (same and del
    // for the old side, same and add for the new) plus one — except a
    // zero-length side names the line BEFORE the hunk, the GNU rule (an
    // insertion at the top of an empty file reads `-0,0`).
    const before = (limit: number, other: Op): number => {
      let n = 0;
      for (let i = 0; i < limit; i++) {
        const op = ops[i]!;
        if (op === Op.same || op === other) n++;
      }
      return n;
    };
    let oldCount = 0;
    let newCount = 0;
    for (let i = start; i < end; i++) {
      if (ops[i] === Op.same) {
        oldCount++;
        newCount++;
      } else if (ops[i] === Op.del) {
        oldCount++;
      } else {
        newCount++;
      }
    }
    const oldBefore = before(start, Op.del);
    const newBefore = before(start, Op.add);
    const oldStart = oldBefore + (oldCount === 0 ? 0 : 1);
    const newStart = newBefore + (newCount === 0 ? 0 : 1);
    out.push(
      `@@ -${oldStart}${oldCount === 1 ? "" : `,${oldCount}`} +${newStart}${newCount === 1 ? "" : `,${newCount}`} @@`,
    );

    // The body walks the same lines the header counted: the seeds are the
    // lines consumed before the hunk, not zero — a hunk below the top of the
    // file must print its own lines, not the file's first ones.
    let oldSeen = oldBefore;
    let newSeen = newBefore;
    for (let i = start; i < end; i++) {
      const op = ops[i]!;
      if (op === Op.same) {
        out.push(` ${from.lines[oldSeen]!}`);
        oldSeen++;
        newSeen++;
      } else if (op === Op.del) {
        out.push(`-${from.lines[oldSeen]!}`);
        oldSeen++;
        // The old side is fully consumed: nothing old can follow, so the
        // missing-newline note lands right here, the GNU spot.
        if (oldSeen === from.lines.length && !from.newlineEnded) out.push(NO_NEWLINE);
      } else {
        out.push(`+${to.lines[newSeen]!}`);
        newSeen++;
        if (newSeen === to.lines.length && !to.newlineEnded) out.push(NO_NEWLINE);
      }
    }
  }

  return [`--- ${label}`, `+++ ${label}`, ...out].join("\n") + "\n";
}
