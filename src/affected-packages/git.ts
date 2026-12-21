/** The calls of the git command line that `affected-packages` makes, each in a folder. */
import { execFileSync, spawnSync } from 'node:child_process';

/** What git prints for `args`, run in `folder`. It fails with git's own message. */
const git = (folder: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd: folder,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // A change of many files has a list longer than node takes by default.
    maxBuffer: Infinity,
  });

/** The path of `folder` from the top of its repository, with a `/` at its end, or nothing at the top. */
export const prefixOf = (folder: string): string =>
  git(folder, 'rev-parse', '--show-prefix').replace(/\n$/u, '');

/** Whether the clone at `folder` has the commit that `name` names. */
export const hasCommit = (folder: string, name: string): boolean =>
  spawnSync('git', ['rev-parse', '--quiet', '--verify', '--end-of-options', `${name}^{commit}`], {
    cwd: folder,
  }).status === 0;

/**
 * The files that change in `range`, each by its path from the top of the repository. A move gives
 * its old path and its new one. A submodule gives the path of its folder, whatever its settings say.
 */
export const changedFiles = (folder: string, range: string): string[] =>
  git(
    folder,
    'diff',
    '--name-only',
    '--no-renames',
    '--no-relative',
    '--ignore-submodules=none',
    '-z',
    '--end-of-options',
    range,
    '--',
  )
    .split('\0')
    .filter((file) => file !== '');
