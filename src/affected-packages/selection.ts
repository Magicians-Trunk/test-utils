/** Which packages of a workspace a change affects, as the arguments for `pnpm` or `vp run`. */
import { posix } from 'node:path';
import ignore from 'ignore';

/** The packages that a change affects, and why. */
export interface Selection {
  /** Every package, some of them, or none. */
  selection: 'every' | 'some' | 'none';
  /** Why, in a sentence. */
  reason: string;
  /** The folders of the changed packages, from the top of the workspace. Only `some` has any. */
  packages: string[];
  /**
   * The arguments that select the packages and their dependents for `pnpm` or `vp run`, in the folder
   * that the command runs in.
   */
  arguments: string[];
}

/** A change, and the workspace that it is in. */
export interface Change {
  /** The changed files, each by its path from the top of the git repository. */
  files: readonly string[];
  /** The folders of the packages, each by its path from the top of the workspace. */
  folders: readonly string[];
  /** The path of the workspace from the top of the git repository, with a `/` at its end. */
  prefix: string;
  /** The folder that the command runs in, by its path from the top of the workspace. */
  at: string;
  /** The changes that affect no package, as the patterns of a `.gitignore` at the repository's top. */
  ignored: readonly string[];
}

/**
 * A folder that a filter can hold: letters, digits and a few signs. `pnpm` and `vp run` read other
 * signs as a pattern or as the end of the filter, and a shell splits the arguments at a space.
 */
const PLAIN_FOLDER = /^[\p{L}\p{M}\p{N}/@._+-]*$/u;

/** The path to `folder` from `at`, as a filter takes it. Both are paths from the workspace's top. */
function wayTo(folder: string, at: string): string {
  const way = posix.relative(`/${at}`, `/${folder}`) || '.';
  return way.startsWith('.') ? way : `./${way}`;
}

/** The selection of every package, for `why`. */
export const every = (why: string): Selection => ({
  selection: 'every',
  reason: `Every package: ${why}.`,
  packages: [],
  arguments: ['-r'],
});

/**
 * The packages that hold a changed file, and each package around one of those. The arguments also
 * select their dependents. They leave out the workspace's top folder, which can be a dependent too,
 * since its scripts can run the task in every package. A file in no package, such as the lockfile,
 * can change the checks of any package, so it selects every package. So does a change with no files,
 * and a changed package whose folder a filter cannot hold.
 */
export function selectionOf({ files, folders, prefix, at, ignored }: Change): Selection {
  if (files.length === 0) {
    return every('the change has no files');
  }
  // By default the patterns match capital and small letters alike.
  const code = ignore({ ignorecase: false }).add(ignored).filter(files);
  if (code.length === 0) {
    return {
      selection: 'none',
      reason: 'No package: the command ignores every changed file.',
      packages: [],
      arguments: [],
    };
  }
  const selected = new Set<string>();
  for (const file of code) {
    // The path of a submodule is its folder's own.
    const owners = folders.filter((folder) =>
      `${file}/`.startsWith(`${posix.join(prefix, folder)}/`),
    );
    if (owners.length === 0) {
      return every(`${file} is in no package`);
    }
    for (const owner of owners) {
      selected.add(owner);
    }
  }
  const packages = [...selected].toSorted();
  const odd = packages.find((folder) => !PLAIN_FOLDER.test(folder));
  if (odd !== undefined) {
    return every(`the name of the folder ${odd} has a character that a filter cannot hold`);
  }
  return {
    selection: 'some',
    reason: `Changed packages and their dependents: ${packages.join(', ')}.`,
    packages,
    arguments: [
      ...packages.map((folder) => `...{${wayTo(folder, at)}}`),
      `!{${wayTo('', at)}}`,
    ].flatMap((filter) => ['--filter', filter]),
  };
}
