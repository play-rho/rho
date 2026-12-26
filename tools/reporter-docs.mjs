/**
 * The reporters' structural self-lint: the CI's reporters workflow runs it
 * over the four documents `rho test --reporter junit|json` and `rho lint
 * --format sarif|json` wrote, and the run fails when a document does not
 * parse, does not carry the schema's shape, or declares counts that
 * disagree with its own elements. Usage:
 *
 *   node tools/reporter-docs.mjs <junit.xml> <test.json> <rho.sarif> <lint.json>
 *
 * This is the writers' gate — the documents a runner will consume come out
 * well-formed and internally consistent. The runner-side verification (a
 * test-reporter action on the JUnit document, code scanning on the SARIF
 * document) is the CI's consuming side, not this gate.
 */

import { readFileSync } from "node:fs";

const fail = (message) => {
  console.error(`reporter-docs: ${message}`);
  process.exit(1);
};
const eq = (actual, expected, what) => {
  if (actual !== expected) fail(`${what}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
};
const assertJson = (text, file) => {
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`${file} is not valid JSON: ${err.message}`);
  }
};

const [junitFile, testJsonFile, sarifFile, lintJsonFile] = process.argv.slice(2);
if (junitFile === undefined || testJsonFile === undefined || sarifFile === undefined || lintJsonFile === undefined) {
  fail("usage: node tools/reporter-docs.mjs <junit.xml> <test.json> <rho.sarif> <lint.json>");
}

// ---- The JUnit document -------------------------------------------------
//
// One <testsuite> per test file, one <testcase> per suite run, the counts
// declared on <testsuites> agreeing with the elements, every time a JUnit
// seconds spelling, and the whole document balanced.

const junit = readFileSync(junitFile, "utf8");
if (!junit.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')) {
  fail(`${junitFile} does not open with the XML declaration the serializer writes`);
}
const openers = (tag) => junit.split(`<${tag}`).length - 1;
const closers = (tag) => junit.split(`</${tag}>`).length - 1;
for (const tag of ["testsuites", "testsuite", "testcase", "failure", "system-out"]) {
  const opened = (junit.match(new RegExp(`<${tag}(?=[\\s>/])`, "g")) ?? []).length;
  const closed = (junit.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
  const selfClosing = (junit.match(new RegExp(`<${tag}[^>]*/>`, "g")) ?? []).length;
  if (opened !== closed + selfClosing) {
    fail(`${junitFile}: <${tag}> elements unbalanced (${opened} opened, ${closed} closed, ${selfClosing} self-closed)`);
  }
}
const suitesAttr = Number(/<testsuites [^>]*tests="(\d+)"/.exec(junit)?.[1]);
const failuresAttr = Number(/<testsuites [^>]*failures="(\d+)"/.exec(junit)?.[1]);
if (!Number.isInteger(suitesAttr) || !Number.isInteger(failuresAttr)) {
  fail(`${junitFile}: <testsuites> does not declare numeric tests= and failures= counts`);
}
const suiteCount = (junit.match(/<testsuite /g) ?? []).length;
const failureCount = (junit.match(/<failure /g) ?? []).length;
eq(suiteCount, suitesAttr, `${junitFile}: the declared tests= against the <testsuite> elements`);
eq(failureCount, failuresAttr, `${junitFile}: the declared failures= against the <failure> elements`);
const testcaseCount = (junit.match(/<testcase /g) ?? []).length;
eq(testcaseCount, suiteCount, `${junitFile}: one testcase per testsuite`);
for (const m of junit.matchAll(/time="([^"]+)"/g)) {
  if (!/^\d+\.\d{3}$/.test(m[1])) fail(`${junitFile}: time="${m[1]}" is not a JUnit seconds spelling`);
}

// ---- The test JSON document ---------------------------------------------
//
// The envelope the runner writes: the tallies, the wall clock, one entry
// per suite, the counts agreeing.

const testDoc = assertJson(readFileSync(testJsonFile, "utf8"), testJsonFile);
eq(testDoc.tool, "rho", `${testJsonFile}: tool`);
eq(testDoc.command, "test", `${testJsonFile}: command`);
for (const field of ["passed", "failed", "filteredOut", "durationMs"]) {
  if (typeof testDoc[field] !== "number") fail(`${testJsonFile}: ${field} is not a number`);
}
if (!Array.isArray(testDoc.suites)) fail(`${testJsonFile}: suites is not an array`);
eq(testDoc.suites.length, testDoc.passed + testDoc.failed, `${testJsonFile}: one suite entry per passed+failed`);
for (const suite of testDoc.suites) {
  if (typeof suite.name !== "string" || typeof suite.file !== "string") {
    fail(`${testJsonFile}: a suite entry without name/file`);
  }
  if (typeof suite.passed !== "boolean") fail(`${testJsonFile}: a suite entry without a boolean passed`);
  if (suite.passed && (suite.reason !== undefined || suite.location !== undefined)) {
    fail(`${testJsonFile}: a passing suite carries a failure field`);
  }
  if (!suite.passed && typeof suite.reason !== "string") {
    fail(`${testJsonFile}: a failing suite without its reason`);
  }
}

// ---- The SARIF document -------------------------------------------------
//
// SARIF 2.1.0: the schema, the rho driver, the rules the registry backs,
// and every result citing a known rule with a level and a located region.

const sarif = assertJson(readFileSync(sarifFile, "utf8"), sarifFile);
eq(sarif.$schema, "https://json.schemastore.org/sarif-2.1.0.json", `${sarifFile}: $schema`);
eq(sarif.version, "2.1.0", `${sarifFile}: version`);
if (!Array.isArray(sarif.runs) || sarif.runs.length !== 1) fail(`${sarifFile}: exactly one run`);
const run = sarif.runs[0];
eq(run.tool?.driver?.name, "rho", `${sarifFile}: the tool's driver`);
if (typeof run.tool?.driver?.version !== "string") fail(`${sarifFile}: the driver carries no version`);
if (!Array.isArray(run.tool.driver.rules) || run.tool.driver.rules.length === 0) {
  fail(`${sarifFile}: the driver carries no rules`);
}
const ruleIds = new Set();
for (const rule of run.tool.driver.rules) {
  if (typeof rule.id !== "string" || !/^[EW]\d{4}$/.test(rule.id)) {
    fail(`${sarifFile}: a rule whose id is not a diagnostic code: ${JSON.stringify(rule.id)}`);
  }
  if (typeof rule.shortDescription?.text !== "string" || rule.shortDescription.text === "") {
    fail(`${sarifFile}: rule ${rule.id} without a shortDescription`);
  }
  ruleIds.add(rule.id);
}
if (!Array.isArray(run.results)) fail(`${sarifFile}: results is not an array`);
for (const result of run.results) {
  if (!ruleIds.has(result.ruleId)) {
    fail(`${sarifFile}: a result citing ${JSON.stringify(result.ruleId)}, which the rules do not carry`);
  }
  if (!["warning", "error", "note", "none"].includes(result.level)) {
    fail(`${sarifFile}: a result with an unknown level: ${JSON.stringify(result.level)}`);
  }
  if (typeof result.message?.text !== "string") fail(`${sarifFile}: a result without a message`);
  const region = result.locations?.[0]?.physicalLocation?.region;
  if (!Number.isInteger(region?.startLine) || region.startLine < 1) {
    fail(`${sarifFile}: a result without a startLine region`);
  }
  if (typeof result.locations[0].physicalLocation.artifactLocation?.uri !== "string") {
    fail(`${sarifFile}: a result without an artifactLocation uri`);
  }
}

// ---- The lint JSON document ---------------------------------------------
//
// The tallies, the findings with their locations and fixability, the
// errors beside them, and the counts agreeing.

const lintDoc = assertJson(readFileSync(lintJsonFile, "utf8"), lintJsonFile);
eq(lintDoc.tool, "rho", `${lintJsonFile}: tool`);
eq(lintDoc.command, "lint", `${lintJsonFile}: command`);
const summary = lintDoc.summary;
for (const field of ["files", "findings", "hints", "errors", "failedFiles"]) {
  if (typeof summary?.[field] !== "number") fail(`${lintJsonFile}: summary.${field} is not a number`);
}
if (!Array.isArray(lintDoc.findings) || !Array.isArray(lintDoc.hints) || !Array.isArray(lintDoc.errors)) {
  fail(`${lintJsonFile}: findings/errors are not arrays`);
}
eq(lintDoc.findings.length, summary.findings, `${lintJsonFile}: the findings count against the array`);
eq(lintDoc.errors.length, summary.errors, `${lintJsonFile}: the errors count against the array`);
for (const row of [...lintDoc.findings, ...lintDoc.errors]) {
  if (typeof row.file !== "string" || typeof row.message !== "string") {
    fail(`${lintJsonFile}: a row without file/message`);
  }
  if (!Number.isInteger(row.line) || row.line < 1 || !Number.isInteger(row.column) || row.column < 1) {
    fail(`${lintJsonFile}: a row without a 1-based position: ${JSON.stringify(row)}`);
  }
}
for (const row of lintDoc.findings) {
  if (typeof row.fixable !== "boolean" || !/^W\d{4}$/.test(row.code ?? "")) {
    fail(`${lintJsonFile}: a finding without a W-code and a fixable flag: ${JSON.stringify(row)}`);
  }
}

console.log(
  `reporter-docs: OK — ${junitFile} (${suiteCount} suites, ${failureCount} failures), ` +
    `${testJsonFile} (${testDoc.passed} passed, ${testDoc.failed} failed), ` +
    `${sarifFile} (${run.tool.driver.rules.length} rules, ${run.results.length} results), ` +
    `${lintJsonFile} (${summary.findings} findings, ${summary.errors} errors)`,
);
