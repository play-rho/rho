/**
 * The shared source table: every rho file one instrumented compile loaded,
 * at its composite-source offset. The `rho_debug` section's statement spans
 * and the shadow call stack's call sites are composite offsets; this table
 * is the one mapping from an offset back to the canonical rho file and the
 * 1-based line/column inside it — the mapping diagnostics, breakpoints,
 * stop positions and rho stack frames all read, across the launched root
 * file AND every dependency whose rho source the compile pulled in.
 *
 * Browser-safe: pure string work over the module records the compiler
 * already reports (`ProjectModuleInfo`'s path/base/source triples). The
 * host that builds the table canonicalizes paths for its filesystem (the
 * Node adapter realpaths; the caller's incoming breakpoint paths run
 * through the same canonicalizer before lookup — the session's
 * `canonicalize` option).
 */

/** One rho file of the compiled set, at its composite offset. */
export interface DebugSourceFile {
  /** The canonical display path the compile loaded the file under. */
  path: string;
  /** Composite offset of the file's first character (the join law puts
   * exactly one newline between consecutive files). */
  base: number;
  /** The file's own source text. */
  source: string;
  /**
   * True for a file no disk backs — a binary dependency's synthesized link
   * surface (`<name link surface>`) or the compiler's embedded core module
   * (`core/builtins/mod.rho` and friends). Its text joins the composite
   * (the offsets stay honest) but it is not a file a breakpoint can bind
   * to and not a file a stack frame may report: frames resolving here
   * render opaque under this path, never as a fabricated location.
   */
  synthetic?: boolean;
}

/** The canonical position of one composite offset. */
export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  /** True when the owning file is synthetic (no disk file backs it). */
  synthetic?: boolean;
}

/** Whether a module path names a synthesized file (never a disk file). */
export function isSyntheticSourcePath(path: string): boolean {
  return path.startsWith("<") || path.startsWith("linkdep:");
}

/**
 * Byte offset -> 1-based { line, column } inside one file's own text, the
 * position shape DAP spells. (A byte offset inside a multi-byte character
 * answers the character's line and column — rho sources are read line-wise,
 * so the approximation never misplaces a breakpoint line.)
 */
function positionOf(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

export class SourceTable {
  private readonly files: DebugSourceFile[];
  private readonly byPath: Map<string, DebugSourceFile>;

  private constructor(files: DebugSourceFile[]) {
    this.files = files;
    this.byPath = new Map(files.map((f) => [f.path, f]));
  }

  /**
   * Build over the compiled set (root first, load order — the compiler's
   * module list). Entries whose path names a synthesized file are marked
   * synthetic here, so every consumer shares the law.
   */
  static build(files: DebugSourceFile[]): SourceTable {
    const marked = files.map((f) =>
      !f.synthetic && isSyntheticSourcePath(f.path) ? { ...f, synthetic: true } : f,
    );
    return new SourceTable(marked);
  }

  /** The file a path names, or undefined when the compile loaded no rho
   * source under that path. */
  fileFor(path: string): DebugSourceFile | undefined {
    const normalized = path.split("\\").join("/");
    return this.byPath.get(path) ?? this.byPath.get(normalized);
  }

  /**
   * The canonical position of one composite offset: the offset lands in the
   * last file whose base precedes it (the load order's join law), and the
   * position is that file's own line/column. Undefined past the composite
   * and on the newline each join appends — an offset the compiled set
   * cannot own inside a file gets no location, never a fabricated one.
   */
  locate(offset: number): SourceLocation | undefined {
    if (offset < 0) return undefined;
    let owner = this.files[0];
    for (const file of this.files) {
      if (offset >= file.base) owner = file;
      else break;
    }
    if (owner === undefined) return undefined;
    const local = offset - owner.base;
    if (local >= owner.source.length) return undefined;
    const pos = positionOf(owner.source, local);
    return { file: owner.path, line: pos.line, column: pos.column, ...(owner.synthetic === true ? { synthetic: true } : {}) };
  }
}
