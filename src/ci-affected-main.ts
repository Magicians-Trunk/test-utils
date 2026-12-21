import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { argv } from 'node:process';
import { ciSelection } from './ci-affected.ts';

/** The folder of the Scrivener project that holds the docs, the one argument. */
const [docsProject] = argv.slice(2);
if (docsProject === undefined) {
  throw new Error(
    'Name the folder of the Scrivener project that holds the docs, such as Docs.scriv.',
  );
}

/** Prints `full`, `docs` or the `vp run` filters for this GitHub run, and why on stderr. */
const { output, why } = ciSelection(
  {
    name: process.env.GITHUB_EVENT_NAME ?? '',
    baseRef: process.env.BASE_REF ?? '',
    before: process.env.BEFORE ?? '',
  },
  {
    hasCommit: (sha) => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`]).status === 0,
    changedFiles: (range) =>
      execFileSync('git', ['diff', '--name-only', '--no-renames', range], { encoding: 'utf8' }),
  },
  readFileSync('pnpm-lock.yaml', 'utf8'),
  docsProject,
);
console.error(why);
process.stdout.write(`${output}\n`);
