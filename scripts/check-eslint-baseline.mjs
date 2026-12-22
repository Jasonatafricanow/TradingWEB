#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { ESLint } from 'eslint';

function parseArgs(argv) {
  const opts = {
    baselinePath: resolve(process.cwd(), 'scripts/eslint-baseline.json'),
    reportPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline') opts.baselinePath = resolve(process.cwd(), argv[++i]);
    else if (argv[i] === '--report') opts.reportPath = resolve(process.cwd(), argv[++i]);
  }
  return opts;
}

async function loadEslintReport(reportPath) {
  if (reportPath) return JSON.parse(readFileSync(reportPath, 'utf8'));
  const eslint = new ESLint();
  return eslint.lintFiles(['.']);
}

const opts = parseArgs(process.argv.slice(2));
const baseline = JSON.parse(readFileSync(opts.baselinePath, 'utf8'));
const report = await loadEslintReport(opts.reportPath);
const root = process.cwd();

const errorViolations = [];
const warningCounts = new Map();
let totalWarnings = 0;

for (const fileResult of report) {
  const rel = relative(root, fileResult.filePath).replace(/\\/g, '/');
  for (const msg of fileResult.messages || []) {
    const rule = msg.ruleId || 'parse-error';
    if (msg.severity === 2) {
      errorViolations.push(`${rel}:${msg.line ?? 0} [${rule}] ${msg.message}`);
    } else {
      totalWarnings++;
      const byRule = warningCounts.get(rel) || {};
      byRule[rule] = (byRule[rule] || 0) + 1;
      warningCounts.set(rel, byRule);
    }
  }
}

const baselineRegressions = [];
for (const [rel, rules] of [...warningCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const allowedByRule = baseline.files[rel] || {};
  for (const [rule, count] of Object.entries(rules).sort((a, b) => a[0].localeCompare(b[0]))) {
    const allowed = allowedByRule[rule] ?? 0;
    if (count > allowed) {
      baselineRegressions.push(`${rel} [${rule}]: ${count} > baseline ${allowed}`);
    }
  }
}

const baselineTotal = Object.values(baseline.files).reduce(
  (sum, rules) => sum + Object.values(rules).reduce((s, n) => s + n, 0),
  0,
);

if (errorViolations.length > 0 || baselineRegressions.length > 0) {
  console.error(
    `[eslint-baseline] FAIL: ${errorViolations.length} error(s), ${baselineRegressions.length} baseline regression(s)`,
  );
  for (const msg of errorViolations.slice(0, 50)) console.error(`  [ERROR] ${msg}`);
  for (const msg of baselineRegressions.slice(0, 50)) console.error(`  [REGRESSION] ${msg}`);
  process.exit(1);
}

console.log(
  `[eslint-baseline] PASS: 0 errors | ${totalWarnings} warnings <= baseline ${baselineTotal} across ${warningCounts.size} files`,
);
