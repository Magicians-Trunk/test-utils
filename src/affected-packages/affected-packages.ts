/** The command line of `affected-packages`: its options, its help and what it prints. */
import { relative, sep } from 'node:path';
import { defineCommand } from '@magicians/command-line/commands';
import { UsageError } from '@magicians/command-line/errors';
import { EXIT } from '@magicians/command-line/exit-codes';
import { printJson } from '@magicians/command-line/json';
import type { ArgsDef, CommandContext } from 'citty';
import type { Tool } from '@magicians/command-line/tool';
import { changedFiles, hasCommit, prefixOf } from './git.ts';
import { every, selectionOf } from './selection.ts';
import type { Selection } from './selection.ts';
import { packageFolders, workspaceFrom } from './workspace.ts';

/** What the command prints for a change that affects no package. An empty line would select the root. */
const NONE = 'none';

/** The commits that a change goes from, as the command line gives them. */
interface Start {
  /** The branch or commit that the change left. */
  base?: string | undefined;
  /** The last commit before the change. */
  since?: string | undefined;
}

/** The range of commits of the change in `workspace`, or the selection when there is none to read. */
function rangeOf(workspace: string, { base, since }: Start): string | Selection {
  if ((base === undefined) === (since === undefined)) {
    throw new UsageError('affected-packages needs either --base or --since, and not both.', [
      'base',
      'since',
    ]);
  }
  if (base !== undefined) {
    if (base === '') {
      throw new UsageError('--base has no value. Give it a branch or a commit.', ['base']);
    }
    if (!hasCommit(workspace, base)) {
      throw new UsageError(
        `The clone has no commit ${base}. Fetch it, or give a different one.`,
        ['base'],
        EXIT.notFound,
      );
    }
    return `${base}...HEAD`;
  }
  if (/^0*$/u.test(since!)) {
    return every('the change has no commit before it');
  }
  return hasCommit(workspace, since!)
    ? `${since}..HEAD`
    : every(`the clone has no commit ${since}`);
}

/** The packages that the change affects in the workspace around the working folder. */
function affected(start: Start, ignored: readonly string[]): Selection {
  const workspace = workspaceFrom(process.cwd());
  const prefix = prefixOf(workspace);
  const range = rangeOf(workspace, start);
  if (typeof range !== 'string') {
    return range;
  }
  return selectionOf({
    files: changedFiles(workspace, range),
    folders: packageFolders(workspace),
    prefix,
    at: relative(workspace, process.cwd()).split(sep).join('/'),
    ignored,
  });
}

/** The options of the command. */
const args = {
  base: {
    type: 'string',
    valueHint: 'ref',
    description:
      'Read what the branch changes since it left this branch or commit. Use it for a pull request.',
  },
  since: {
    type: 'string',
    valueHint: 'commit',
    description:
      'Read all changes after this commit. Use it for a push. A commit that the clone does not have, or one of only zeros, selects every package.',
  },
  ignore: {
    type: 'string',
    valueHint: 'patterns',
    description:
      'The changes that affect no package, as the patterns of a .gitignore file at the top of the git repository. Put a comma between two patterns. The last pattern that matches a file decides. One that starts with ! takes the file back, but not when a pattern ignores a folder that holds the file. To take back a part of a folder, ignore what is in the folder, such as docs/*,!docs/fixtures/.',
  },
  json: {
    type: 'boolean',
    description: 'Print the selection, its reason, the changed packages and the arguments as JSON.',
  },
} satisfies ArgsDef;

/** Prints the packages that the change affects, and why. */
function printAffected({
  args: { base, since, ignore = '', json },
}: CommandContext<typeof args>): void {
  const selection = affected(
    { base, since },
    ignore.split(',').map((pattern) => pattern.trim()),
  );
  if (json) {
    printJson(selection);
    return;
  }
  process.stderr.write(`${selection.reason}\n`);
  process.stdout.write(`${selection.arguments.join(' ') || NONE}\n`);
}

/** The tool `affected-packages`, which is one command. */
export const affectedPackages: Tool = {
  name: 'affected-packages',
  description:
    'Print the packages of a pnpm workspace that a change affects, as the arguments for pnpm or vp run. It prints -r for every package, the filters of the changed packages and their dependents, or none. A changed file that is in no package selects every package.',
  groups: [],
  command: defineCommand({ args, run: printAffected }),
  examples: {
    'affected-packages': [
      ['Select what a pull request into main affects.', 'affected-packages --base origin/main'],
      ['Select what the last commit affects.', 'affected-packages --since HEAD~1'],
      [
        'Ignore Markdown, but not in a folder of test fixtures.',
        "affected-packages --base origin/main --ignore '*.md,!**/fixtures/**'",
      ],
    ],
  },
  errors: [],
  bugs: 'https://github.com/Magicians-Trunk/test-utils/issues',
};
