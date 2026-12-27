/** The `rho test` arm: the `*.test.rho` walk under each root's project,
 * the filters, the coverage build, the recorded replay fixtures and the
 * worker-pool run whose verdicts stream in the queue's order; the machine
 * reporters and the LCOV trace read the same outcomes. The pool itself and
 * one file's run (runOneTest) stay with cli.ts's engine wiring — the test
 * worker imports that surface directly.
 */

import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import type { EmitOptions } from "@play-rho/compiler";
import { renderTestJson, renderTestJunit } from "../reporters.js";
import type { TestOutcome } from "../reporters.js";
import { findManifest, loadManifest } from "../manifest.js";
import type { Manifest } from "../manifest.js";
import { dependencyUnitsFor, stdRouteDeclared } from "../embed.js";
import {
  BUILD_FLAG_FLAGS,
  BUILD_VALUE_FLAGS,
  activeBuildBase,
  buildFlagOverrides,
  enabledUnitFeatures,
  featuresFlagValue,
  resolveBuildOptions,
  timeoutFlagValue,
} from "./buildopts.js";
import { blockedNote, discoverTests, type UnreadableDir } from "./discover.js";
import { compilerScopes, diskResolverFor } from "./project.js";
import { USAGE_EXIT, displayPath, loadCompiler, logStep, parseArgs, withManifestErrors, writeStdout } from "./shared.js";
import { isWasmPath, refuseWasmInput } from "./wasm.js";
import {
  DEFAULT_TEST_TIMEOUT_SEC,
  TestTask,
  loadMidiTranscripts,
  loadSerialTranscripts,
  loadWebcodecsTranscripts,
  loadWebglTranscripts,
  loadWebgpuTranscripts,
  coveredLineRanges,
  coveragePercent,
  mergeCoverage,
  parseTestTitle,
  renderLcov,
  refuseWasmtimeOomHook,
  runTestPool,
} from "../cli.js";
import type { CommandContext } from "./context.js";

export async function runTest({ args, cmd }: CommandContext): Promise<void> {
  const { inputs, flags, values, multiValues } = parseArgs(
    "test",
    args.slice(1),
    ["--wasmtime", "--list", "--filter", "--timeout", "--coverage", "--lcov", "--reporter", "-q", "--quiet", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--debug", "--set", "--features", ...BUILD_FLAG_FLAGS, ...BUILD_VALUE_FLAGS],
    "accepted flags: --wasmtime, --list, --filter <S>, --timeout <seconds>, --coverage, --lcov <file>, --reporter <human|junit|json>, -q/--quiet, --serial-transcripts <dir>, --webcodecs-transcripts <dir>, --webgl-transcripts <dir>, --webgpu-transcripts <dir>, --midi-transcripts <dir>, --profile <name>, --debug, --set NAME=value, --features <a,b>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook",
    ["--filter", "--timeout", "--lcov", "--reporter", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--set", "--features", ...BUILD_VALUE_FLAGS],
    true,
    false,
    ["--filter", "--set"],
  );
  const listOnly = flags.has("--list");
  const quiet = flags.has("-q") || flags.has("--quiet");
  const useWasmtime = flags.has("--wasmtime");
  // The machine reporters: `--reporter junit|json` writes the run's
  // results as ONE document on stdout — the same outcomes the human
  // verdict lines print, serialized, nothing else on the channel — and
  // the exit status still says whether the suite passed. An unknown
  // reporter name is a usage refusal naming the valid values.
  const reporter = values.get("--reporter") ?? "human";
  if (reporter !== "human" && reporter !== "junit" && reporter !== "json") {
    console.error(`error: unknown reporter '${reporter}' for 'rho test' (accepted: human, junit, json)`);
    process.exit(USAGE_EXIT);
  }
  const filters = multiValues.get("--filter") ?? [];
  if (filters.some((f) => f.length === 0)) {
    console.error("error: --filter needs a non-empty substring");
    process.exit(USAGE_EXIT);
  }
  const timeoutSec = timeoutFlagValue(values) ?? DEFAULT_TEST_TIMEOUT_SEC;
  // Coverage (`--coverage`): every file compiles as the coverage build and
  // its run's statement counts report under the verdict line. The counters
  // are read out of the in-process instance's memory, so the external
  // engine cannot serve them — the same law `rho run --report` keeps.
  const wantCoverage = flags.has("--coverage");
  if (wantCoverage && useWasmtime) {
    console.error(
      "error: --coverage reads the in-process engine's counter table after each run — --wasmtime runs the files externally and cannot provide it",
    );
    process.exit(USAGE_EXIT);
  }
  const lcovPath = values.get("--lcov");
  if (lcovPath !== undefined) {
    // The trace needs the counters, so it rides the coverage build: a bare
    // --lcov without --coverage would write a file nobody instrumented for.
    if (!wantCoverage) {
      console.error("error: --lcov writes the coverage counters' LCOV tracefile — pass --coverage beside it");
      process.exit(USAGE_EXIT);
    }
    if (lcovPath.length === 0) {
      console.error("error: --lcov needs a file path");
      process.exit(USAGE_EXIT);
    }
    // One document owns stdout: a `-` tracefile and a machine reporter
    // cannot both write the channel.
    if (lcovPath === "-" && reporter !== "human") {
      console.error(
        "error: --lcov - writes the LCOV tracefile on stdout — a --reporter document owns the same channel; name an --lcov <file> instead",
      );
      process.exit(USAGE_EXIT);
    }
  }
  // The recorded serial ports the rho_serial group replays — the same law
  // `rho run --serial-transcripts` keeps, loaded once for the whole run
  // and shared by every task (a bad fixture is a clean error before any
  // file compiles). Without the flag the group replays the empty recorded
  // farm: every open answers the no-such-device condition.
  if (useWasmtime && values.get("--serial-transcripts") !== undefined) {
    console.error(
      "error: --serial-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const serialFlag = values.get("--serial-transcripts");
  const serialTranscripts = serialFlag !== undefined ? loadSerialTranscripts(serialFlag) : undefined;
  // The recorded webcodecs encoders — the same law `rho run
  // --webcodecs-transcripts` keeps, loaded once for the whole run and
  // shared by every task (a bad fixture is a clean error before any
  // file compiles). Without the flag the group replays the empty
  // recorded farm; frames and pools are unaffected.
  if (useWasmtime && values.get("--webcodecs-transcripts") !== undefined) {
    console.error(
      "error: --webcodecs-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webcodecsFlag = values.get("--webcodecs-transcripts");
  const webcodecsTranscripts = webcodecsFlag !== undefined ? loadWebcodecsTranscripts(webcodecsFlag) : undefined;
  // The recorded WebGL contexts the rho_webgl group replays — the same
  // law `rho run --webgl-transcripts` keeps, loaded once for the whole
  // run and shared by every task (a bad fixture is a clean error before
  // any file compiles). Without the flag the group replays the empty
  // recorded farm: every create answers the no-such-context condition.
  if (useWasmtime && values.get("--webgl-transcripts") !== undefined) {
    console.error(
      "error: --webgl-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webglFlag = values.get("--webgl-transcripts");
  const webglTranscripts = webglFlag !== undefined ? loadWebglTranscripts(webglFlag) : undefined;
  // The recorded WebGPU devices the rho_webgpu group replays — the same
  // law, one namespace over: a directory of JSON transcripts, loaded up
  // front and shared by every task; without the flag the group replays
  // the empty recorded farm, and a webgpu module still runs.
  if (useWasmtime && values.get("--webgpu-transcripts") !== undefined) {
    console.error(
      "error: --webgpu-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webgpuFlag = values.get("--webgpu-transcripts");
  const webgpuTranscripts = webgpuFlag !== undefined ? loadWebgpuTranscripts(webgpuFlag) : undefined;
  // The recorded MIDI devices the rho_midi group replays — the same
  // law, one namespace over: a directory of JSON transcripts, loaded up
  // front and shared by every task; without the flag the group replays
  // the empty recorded farm, and a midi module still runs.
  if (useWasmtime && values.get("--midi-transcripts") !== undefined) {
    console.error(
      "error: --midi-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const midiFlag = values.get("--midi-transcripts");
  const midiTranscripts = midiFlag !== undefined ? loadMidiTranscripts(midiFlag) : undefined;
  const overrides = buildFlagOverrides(flags, values, multiValues);
  const featureOverride = featuresFlagValue(values);

  // 'rho test' stays a source command: a compiled module named as a path is
  // refused here, by its extension alone and before any file is read — the
  // module's bytes must never reach the parser and come back out as a
  // diagnostic full of binary noise. The gate is the same one 'rho run'
  // speaks, and the cure is the command built for modules.
  for (const input of inputs) {
    if (isWasmPath(input)) {
      console.error(
        `error: '${displayPath(input)}' is a compiled module — compiled modules are not test sources: 'rho test' compiles *.test.rho files every run; run a module with 'rho run'`,
      );
      process.exit(USAGE_EXIT);
    }
  }

  // What to search: with no paths, the enclosing project (the manifest is
  // found by walking up from the working directory) when there is one, the
  // working directory otherwise; each path given is one file to run as it
  // stands, or a directory searched with the same rules. Each root forms a
  // group governed by the project its directory sits in — the manifest's
  // `[build]` options (the dev-mode profile layered over them — test is a
  // dev-defaulting command — or the selected profile's,
  // `--profile`) and the `[dependencies]` graph shape those tests'
  // compiles — so a project can be tested by naming its directory from
  // anywhere. A file named directly honors the manifest found walking up
  // from IT (the same file-mode law `rho run` keeps), or runs standalone
  // when there is none.
  let defaultRoot = process.cwd();
  if (inputs.length === 0) {
    const found = findManifest(process.cwd());
    if (found !== null) {
      defaultRoot = withManifestErrors(() => loadManifest(found)).dir;
    }
  }
  const groups: { buildOpts: EmitOptions; manifest: Manifest | undefined; files: Set<string>; unitFeatures?: { declared: string[]; enabled: string[] } }[] = [];
  // The directories the searches could not read: the nothing-found refusal
  // below names every one of them — a skip is a named line, never a silent
  // one.
  const blocked: UnreadableDir[] = [];
  for (const root of inputs.length > 0 ? inputs : [defaultRoot]) {
    let stats;
    try {
      stats = statSync(root);
    } catch {
      console.error(`error: '${root}' does not exist`);
      process.exit(USAGE_EXIT);
    }
    // Roots are taken through realpath, so a path spelled through a symlink
    // (/tmp for /private/tmp on macOS, say) displays and dedupes as the
    // path relative to the working directory, which the kernel already
    // reports spelled out.
    let base: string;
    try {
      base = realpathSync(root);
    } catch {
      base = resolve(root);
    }
    // The group's project: the manifest found at or above a directory
    // root — the default root's enclosing project, or the project a named
    // directory sits in — or, for a file root, the manifest found above
    // the file. The group's build configuration resolves (and refuses)
    // before the search, the same precedence the single-project shape
    // kept: a bad --profile or a hook module under --wasmtime is the
    // error whether or not the search finds any files.
    let manifest: Manifest | undefined;
    let fileModeNote: string | undefined;
    if (stats.isDirectory()) {
      const found = findManifest(base);
      if (found !== null) manifest = withManifestErrors(() => loadManifest(found));
    } else {
      const found = findManifest(dirname(base));
      if (found !== null) {
        manifest = withManifestErrors(() => loadManifest(found));
        fileModeNote = base;
      }
    }
    if (manifest === undefined && featureOverride !== undefined) {
      console.error("error: --features needs a rho.toml above the test path — a [features] table declares the names, and no manifest sits above this one");
      process.exit(USAGE_EXIT);
    }
    const resolvedTestBuild = resolveBuildOptions(
      activeBuildBase(manifest, values, flags, fileModeNote !== undefined ? { name: "test", fileMode: fileModeNote } : { name: "test" }),
      overrides,
      manifest?.host.target,
    );
    // The `[features]` selection rides the group the way the `[host]`
    // table does: the files under one root compile under one project's
    // feature set.
    const groupUnitFeatures = manifest !== undefined ? enabledUnitFeatures(manifest, featureOverride) : undefined;
    // The `[host]` table rides the group's compile options: the wasi
    // setting gates each test file's WASI needs at their sites, the same
    // shape a build or run of the project gets.
    const buildOpts =
      manifest?.host.wasi !== undefined ? { ...resolvedTestBuild, host: manifest.host } : resolvedTestBuild;
    if (useWasmtime && buildOpts.oom === "hook") refuseWasmtimeOomHook();
    const files = new Set<string>();
    if (stats.isDirectory()) {
      const walk = discoverTests(base);
      for (const file of walk.files) files.add(resolve(file));
      blocked.push(...walk.blocked);
    } else {
      files.add(resolve(base));
    }
    groups.push({ buildOpts, manifest, files, ...(groupUnitFeatures !== undefined ? { unitFeatures: groupUnitFeatures } : {}) });
  }
  const ordered: string[] = [];
  const claimed = new Set<string>();
  for (const group of groups) {
    for (const file of [...group.files].sort()) {
      if (!claimed.has(file)) {
        claimed.add(file);
        ordered.push(file);
      }
    }
  }
  if (ordered.length === 0) {
    console.error(
      (inputs.length > 0
        ? `error: no '*.test.rho' test files found under ${inputs.join(", ")}`
        : defaultRoot !== process.cwd()
          ? `error: no '*.test.rho' test files found under the project at ${displayPath(defaultRoot)}`
          : "error: no '*.test.rho' test files found under the current directory") + blockedNote(blocked),
    );
    process.exit(USAGE_EXIT);
  }

  // Name-based selection: `--filter S` keeps the tests whose path relative
  // to the working directory, or whose display title (the leading
  // `// title:` comment), contains S case-insensitively; repeated filters
  // are OR-ed. Matching nothing is an error naming every filter and how
  // much was searched — a typo'd filter must never dress an empty run up
  // as a green one.
  let selected = ordered;
  if (filters.length > 0) {
    const needles = filters.map((f) => f.toLowerCase());
    selected = ordered.filter((file) => {
      const rel = relative(process.cwd(), file);
      let title = "";
      try {
        title = parseTestTitle(readFileSync(file, "utf8")) ?? "";
      } catch {
        // Unreadable here; runOneTest reports the read failure properly.
      }
      return needles.some(
        (needle) => rel.toLowerCase().includes(needle) || title.toLowerCase().includes(needle),
      );
    });
    if (selected.length === 0) {
      const listed = filters.map((f) => `--filter '${f}'`).join(", ");
      const searched = `${ordered.length} test file${ordered.length === 1 ? "" : "s"} searched`;
      console.error(`error: no test name or path matches ${listed} (${searched})`);
      process.exit(USAGE_EXIT);
    }
  }
  const filteredOut = ordered.length - selected.length;

  if (listOnly) {
    for (const file of selected) {
      console.log(relative(process.cwd(), file));
    }
    process.exit(0);
  }

  // The run queue, in the discovery order the serial loop kept: per group
  // (a file two groups claim runs under both, as before), each group's
  // selected files in their sorted order, carrying that group's resolved
  // build options and dependency graph.
  const tasks: TestTask[] = [];
  for (const group of groups) {
    // This group's selected files; a group none of whose tests survived
    // the filter contributes nothing. Its build options are already
    // resolved; the dependency graph rides the group's project.
    const files = selected.filter((file) => group.files.has(file));
    if (files.length === 0) continue;
    const scopes = group.manifest !== undefined ? compilerScopes(group.manifest, true) : undefined;
    for (const file of files) {
      tasks.push({
        file,
        wasmtime: useWasmtime,
        // --coverage turns every file's compile into the coverage build —
        // the flag layers over the group's manifest shape the way a build
        // flag would.
        build: wantCoverage ? { ...group.buildOpts, coverage: true } : group.buildOpts,
        ...(scopes !== undefined ? { scopes } : {}),
        // The resolver carries the undeclared-std cure: with no manifest
        // above a test file (or a manifest declaring no std route), an
        // std import names the declaration and install steps.
        ...(scopes === undefined || !stdRouteDeclared(scopes) ? { resolve: diskResolverFor(scopes) } : {}),
        ...(group.unitFeatures !== undefined ? { unitFeatures: group.unitFeatures } : {}),
        timeoutSec,
        ...(serialTranscripts !== undefined ? { serialTranscripts } : {}),
        ...(webcodecsTranscripts !== undefined ? { webcodecsTranscripts } : {}),
        ...(webglTranscripts !== undefined ? { webglTranscripts } : {}),
        ...(webgpuTranscripts !== undefined ? { webgpuTranscripts } : {}),
        ...(midiTranscripts !== undefined ? { midiTranscripts } : {}),
      });
    }
  }

  let passed = 0;
  let failed = 0;
  // Every outcome, in the order its verdict printed — the coverage merge,
  // the LCOV trace and the machine reporters read the same run order the
  // output shows.
  const outcomes: TestOutcome[] = [];
  // The machine channel starts with the run: the reporters' `durationMs`
  // is the whole queue's wall clock.
  const testRunStart = Date.now();
  // The pool: files run on worker lanes — one thread per lane, as many
  // lanes as the machine has cores — while the verdicts still print in the
  // queue's order, the serial run's output, streamed. A file that runs
  // past its `--timeout` dies with its worker and fails naming it (the
  // deadline is the lane's timer; the test's own thread is gone). Under a
  // machine reporter the verdict lines and the failure detail stay off the
  // channels — the document carries them; the exit status carries the
  // verdict.
  await runTestPool(tasks, (outcome) => {
    outcomes.push(outcome);
    logStep(`${outcome.passed ? "passed" : "failed"} ${outcome.file ?? outcome.name} in ${outcome.durationMs ?? 0} ms`);
    if (outcome.passed) {
      passed += 1;
      // Quiet keeps the verdict to the summary: a passing test says nothing.
      if (reporter === "human" && !quiet) {
        console.log(`✔ ${outcome.name}`);
        // A green run's named skips print indented under the verdict
        // they did not run under — the same honesty a failure's report
        // keeps under the failing line. A skip is a named line, never a
        // silent one.
        for (const line of outcome.skips ?? []) {
          console.log(`  ${line}`);
        }
      }
    } else {
      failed += 1;
      if (reporter === "human") console.log(`✘ ${outcome.name} — ${outcome.reason}`);
    }
    // The file's coverage summary prints after its result line — a passing
    // file's under the verdict, a failing file's under the failure (its
    // counters are the partial run's, the same honesty the leak report
    // keeps for a trapped run). Quiet drops a passing file's line with its
    // verdict; failing files always speak. A machine reporter leaves the
    // channel to the document; the JSON one carries the coverage rows.
    if (reporter === "human" && outcome.coverage !== undefined && (outcome.passed ? !quiet : true)) {
      for (const file of outcome.coverage) {
        console.log(
          `  coverage ${file.file}: ${file.covered}/${file.total} statements (${coveragePercent(file.covered, file.total)}) — lines ${coveredLineRanges(file.lines)}`,
        );
      }
    }
    if (!outcome.passed && reporter === "human") {
      // A failed run's own stdout — the suite's failure report, the lines
      // that say which check broke and what arrived instead — prints
      // indented under the result line, and a compile failure carries its
      // first diagnostic the way `rho check` prints it; both on stderr, so
      // the result lines stay one per test. A leak report — the exit
      // check's evidence, the type and the allocation site per object —
      // prints the same way, under the verdict it failed.
      if (outcome.stdout !== undefined && outcome.stdout !== "") {
        const lines = outcome.stdout.split("\n");
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        for (const line of lines) {
          console.error(`  ${line}`);
        }
      }
      if (outcome.leakReport !== undefined) {
        for (const line of outcome.leakReport.split("\n")) {
          console.error(`  ${line}`);
        }
      }
      if (outcome.diagnostic !== undefined) {
        console.error(outcome.diagnostic);
      }
    }
  });
  const testRunMs = Date.now() - testRunStart;
  if (reporter === "junit") {
    writeStdout(renderTestJunit(outcomes, { passed, failed, filteredOut, durationMs: testRunMs }));
  } else if (reporter === "json") {
    writeStdout(renderTestJson(outcomes, { passed, failed, filteredOut, durationMs: testRunMs }));
  } else {
    let summary = `${passed} passed, ${failed} failed`;
    if (filters.length > 0) summary += `, ${filteredOut} filtered out`;
    console.log(summary);
    // The coverage total, after the suite's summary: the sources merged
    // across every file's run (counts additive, exactly what geninfo-style
    // merging does), then the LCOV tracefile when --lcov named one.
    if (wantCoverage) {
      const merged = mergeCoverage(outcomes);
      const total = [...merged.values()].reduce((sum, f) => sum + f.total, 0);
      const covered = [...merged.values()].reduce((sum, f) => sum + f.covered, 0);
      console.log(
        `coverage total: ${covered}/${total} statements (${coveragePercent(covered, total)}) across ${merged.size} source file${merged.size === 1 ? "" : "s"}`,
      );
    }
  }
  if (wantCoverage && lcovPath !== undefined) {
    const merged = mergeCoverage(outcomes);
    const text = renderLcov(merged);
    try {
      if (lcovPath === "-") {
        process.stdout.write(text);
      } else {
        writeFileSync(lcovPath, text);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(lcovPath)}': ${msg}`);
      process.exit(1);
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}
