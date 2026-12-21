/**
 * Prints `true` when a passed run of this workflow tested the tree of the pushed commit, and
 * `false` when not, with why on stderr. It reads the push from `GITHUB_API_URL`,
 * `GITHUB_REPOSITORY`, `GITHUB_SHA`, `GITHUB_RUN_ID` and `GH_TOKEN`, and only reads from GitHub.
 */

import { testedAlready } from './ci-tested.ts';

/** The value of the environment variable `name`. It stops the run when the variable is not set. */
function variable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`ci-tested: ${name} is not set. Run it from CI's push run.`);
    process.exit(1);
  }
  return value;
}

const { tested, why } = await testedAlready(
  {
    api: variable('GITHUB_API_URL'),
    repository: variable('GITHUB_REPOSITORY'),
    sha: variable('GITHUB_SHA'),
    runId: variable('GITHUB_RUN_ID'),
    token: variable('GH_TOKEN'),
  },
  fetch,
);
console.error(why);
process.stdout.write(`${tested}\n`);
