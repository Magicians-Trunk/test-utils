/**
 * Fails when CI's Test steps miss a tested package or run out of dependency order. It reads the
 * workspace packages as `vp ls --json` lists them on stdin, and the tested packages' names as its
 * arguments. It prints each problem as a GitHub error, and only reads files.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dependencyNames, testStepProblems } from './ci-test-steps.ts';

let json = '';
for await (const chunk of process.stdin) {
  json += String(chunk);
}
const listed: { name: string; path: string }[] = JSON.parse(json);
const workspace = listed.map(({ name, path }) => ({
  name,
  dependencies: dependencyNames(readFileSync(join(path, 'package.json'), 'utf8')),
}));
const problems = testStepProblems(
  readFileSync('.github/workflows/ci.yml', 'utf8'),
  workspace,
  process.argv.slice(2),
);
for (const problem of problems) {
  process.stdout.write(`::error::${problem}\n`);
}
if (problems.length > 0) {
  process.exit(1);
}
