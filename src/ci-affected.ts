/**
 * What CI checks for a change beyond the repo-wide checks: every package, no package (the change
 * is only docs), or the changed packages and their dependents.
 */
type Affected =
  | { kind: 'full'; reason: string }
  | { kind: 'docs' }
  | { kind: 'packages'; packages: string[] };

/**
 * The workspace's package folders, from the lockfile's `importers`: exactly the packages pnpm
 * installed, so `vp run` knows each one. It leaves out the root (`.`): a root file is no
 * package's.
 */
function workspacePackages(lockfile: string): string[] {
  const start = lockfile.indexOf('\nimporters:\n');
  if (start === -1) {
    return [];
  }
  const packages: string[] = [];
  for (const line of lockfile.slice(start + '\nimporters:\n'.length).split('\n')) {
    if (line !== '' && !line.startsWith(' ')) {
      break;
    }
    const importer = /^ {2}([^\s:]+):/.exec(line)?.[1];
    if (importer !== undefined && importer !== '.') {
      packages.push(importer);
    }
  }
  return packages;
}

/**
 * Folders whose Markdown is a package's input: test fixtures, the templates generators copy, and
 * the Agent Skills plugins, whose tests parse each agent page and skill.
 */
const inputFolders = new Set(['fixtures', 'template', 'templates', 'plugin', 'skills-plugin']);

/**
 * Whether `file` is documentation, which only the repo-wide checks read: format, lint, slop and
 * `docs:check`, which holds the committed pages to the docs project. Documentation is
 * `docsProject`, the folder of the Scrivener project that holds the docs, and every Markdown page.
 * The exceptions are a `SKILL.md`, which skill tests parse, and the Markdown in test fixtures,
 * templates and plugins.
 */
function isDoc(file: string, docsProject: string): boolean {
  if (file.startsWith(`${docsProject}/`)) {
    return true;
  }
  if (!file.endsWith('.md')) {
    return false;
  }
  const parts = file.split('/');
  return parts.at(-1) !== 'SKILL.md' && !parts.some((part) => inputFolders.has(part));
}

/**
 * The packages `changed` files are in, and every package enclosing those (a template package's
 * files are its parent's too). Docs select no package, and a change of only docs selects none.
 * A file in no package, such as the lockfile, the root config or `.github/`, can change any
 * package's checks, so it selects every package. `docsProject` is the docs project's folder.
 */
function affectedPackages(changed: string[], packages: string[], docsProject: string): Affected {
  if (changed.length === 0) {
    return { kind: 'full', reason: 'no changed files were given' };
  }
  const code = changed.filter((file) => !isDoc(file, docsProject));
  if (code.length === 0) {
    return { kind: 'docs' };
  }
  const selected = new Set<string>();
  for (const file of code) {
    const owners = packages.filter((folder) => file.startsWith(`${folder}/`));
    if (owners.length === 0) {
      return { kind: 'full', reason: `${file} is in no package` };
    }
    for (const owner of owners) {
      selected.add(owner);
    }
  }
  return { kind: 'packages', packages: [...selected].toSorted() };
}

/**
 * What CI passes to `vp run` for `changedFiles` (`git diff --name-only`, one path a line):
 * `full`, `docs` (no package task runs), or one `--filter ...{./<folder>}` per package, which
 * selects it and its dependents. The root is a dependent of the packages it depends on, and its
 * scripts run the task in every package, so `--filter !{.}` leaves it out. `docsProject` is the
 * folder of the Scrivener project that holds the docs.
 */
export function ciAffected(
  changedFiles: string,
  lockfile: string,
  docsProject: string,
): { output: string; why: string } {
  const changed = changedFiles.split('\n').filter((file) => file !== '');
  const affected = affectedPackages(changed, workspacePackages(lockfile), docsProject);
  if (affected.kind === 'full') {
    return { output: 'full', why: `Every package: ${affected.reason}.` };
  }
  if (affected.kind === 'docs') {
    return { output: 'docs', why: 'No package: every changed file is documentation.' };
  }
  return {
    output: [
      ...affected.packages.map((folder) => `--filter ...{./${folder}}`),
      '--filter !{.}',
    ].join(' '),
    why: `Changed packages and their dependents: ${affected.packages.join(', ')}.`,
  };
}

/** The selection that checks every package, and why. */
const full = (reason: string) => ({ output: 'full', why: `Every package: ${reason}.` });

/** The run that CI chooses for, from its GitHub event. */
export interface CiEvent {
  /** `pull_request`, `push` or `schedule`. */
  name: string;
  /** A pull request's base branch. */
  baseRef: string;
  /** The commit a push moved its branch from: all zeros when the push made the branch. */
  before: string;
}

/** The Git questions that the choice asks, so tests answer them without a repository. */
export interface CiGit {
  /** Whether the clone has `sha` as a commit. */
  hasCommit(sha: string): boolean;
  /** `git diff --name-only --no-renames <range>`, one path a line (a move lists its old path). */
  changedFiles(range: string): string;
}

/**
 * What CI checks for `event`, as `ciAffected` prints it. CI checks a pull request on what it
 * changes against its base. It checks a push to main on everything that the push brought, from its
 * `before` commit, so it checks a push of several commits whole. A nightly run checks every
 * package. A push with no `before` to diff from, one that made the branch or whose `before` the
 * clone lacks (a force push leaves it unreachable), checks every package. `docsProject` is the
 * folder of the Scrivener project that holds the docs.
 */
export function ciSelection(
  event: CiEvent,
  git: CiGit,
  lockfile: string,
  docsProject: string,
): { output: string; why: string } {
  if (event.name === 'pull_request') {
    return ciAffected(git.changedFiles(`origin/${event.baseRef}...HEAD`), lockfile, docsProject);
  }
  if (event.name !== 'push') {
    return full(`a ${event.name} run checks everything`);
  }
  if (/^0*$/.test(event.before)) {
    return full('the push has no commit before it to diff from');
  }
  if (!git.hasCommit(event.before)) {
    return full(`the push's before commit ${event.before} is not in the clone`);
  }
  return ciAffected(git.changedFiles(`${event.before}..HEAD`), lockfile, docsProject);
}
