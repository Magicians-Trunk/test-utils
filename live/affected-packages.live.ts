/**
 * The command `affected-packages`, with the real git, in a new repository in TMPDIR. It must read the
 * changes of a branch and of a push as git gives them, with a move and a name outside ASCII, and it
 * must find a workspace that is a folder of the repository.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

const BIN = join(import.meta.dirname, '..', 'src', 'affected-packages', 'bin.ts');
/** The lockfile of a workspace with four packages, one of them a submodule. */
const LOCKFILE =
  "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  one: {}\n  two: {}\n  three: {}\n  part: {}\n";

let folder: string;
let workspace: string;

/** Runs git in the repository, with an author of its own and none of the host's settings. */
function git(...args: string[]): string {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  return execFileSync('git', args, { cwd: folder, env, encoding: 'utf8' }).trim();
}

/** Writes a file of the repository. */
function write(file: string, text: string): void {
  mkdirSync(dirname(join(folder, file)), { recursive: true });
  writeFileSync(join(folder, file), text);
}

/** Commits all that is in the folder, and gives the commit's id. */
function committed(message: string): string {
  git('add', '--all');
  git('commit', '--quiet', '--message', message);
  return git('rev-parse', 'HEAD');
}

/** Runs the command in a folder, and gives its exit code and what it prints. */
function run(cwd: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}

/** The packages that the command gives as JSON. */
const packagesOf = (...args: string[]): unknown =>
  JSON.parse(run(workspace, ...args, '--json').stdout).packages;

describe('affected-packages with the real git', () => {
  let first: string;
  let moved: string;
  beforeAll(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'affected-packages-live-')));
    workspace = join(folder, 'web');
    git('init', '--quiet', '--initial-branch', 'main');
    write('web/pnpm-workspace.yaml', "packages: ['*']\n");
    write('web/package.json', '{ "name": "top", "scripts": { "say": "echo says top" } }');
    for (const name of ['one', 'two', 'three']) {
      write(
        `web/${name}/package.json`,
        JSON.stringify({ name, scripts: { say: `echo says ${name}` } }),
      );
    }
    write('web/pnpm-lock.yaml', LOCKFILE);
    write('web/one/a.ts', 'one\n');
    write('web/three/c.ts', 'three\n');
    first = committed('first');
    git('switch', '--quiet', '--create', 'change');
    renameSync(join(workspace, 'one', 'a.ts'), join(workspace, 'two', 'a.ts'));
    moved = committed('a move from one to two');
    write('web/two/né "b".ts', 'two\n');
    committed('a name that git quotes');
    git('switch', '--quiet', 'main');
    write('web/three/c.ts', 'more\n');
    committed('a change on main');
    git('switch', '--quiet', 'change');
  });
  afterAll(() => {
    rmSync(folder, { recursive: true });
  });

  it('reads only what the branch changes since it left its base', () => {
    expect(packagesOf('--base', 'main')).toEqual(['one', 'two']);
  });

  it('reads the changes after a commit', () => {
    expect(packagesOf('--since', first)).toEqual(['one', 'two']);
    expect(packagesOf('--since', moved)).toEqual(['two']);
  });

  it.each(['', 'two', 'three'])(
    'prints arguments that select the packages where the command runs (%j)',
    (name) => {
      const cwd = join(workspace, name);
      const { stdout } = run(cwd, '--since', moved);
      const said = execFileSync('vp', ['run', ...stdout.trim().split(' '), 'say'], {
        cwd,
        encoding: 'utf8',
      });
      expect(said.match(/^says .*$/gmu)).toEqual(['says two']);
    },
  );

  it('sees a submodule that is a package, also when git ignores its changes', () => {
    const before = git('rev-parse', 'HEAD');
    write('.gitmodules', '[submodule "part"]\n\tpath = web/part\n\turl = ./part\n\tignore = all\n');
    git('add', '.gitmodules');
    git('update-index', '--add', '--cacheinfo', `160000,${first},web/part`);
    git('commit', '--quiet', '--message', 'a submodule');
    const added = git('rev-parse', 'HEAD');
    git('update-index', '--cacheinfo', `160000,${moved},web/part`);
    git('commit', '--quiet', '--message', 'the submodule moves on');
    expect(packagesOf('--since', added)).toEqual(['part']);
    git('reset', '--quiet', '--hard', before);
  });

  it('selects every package after a commit that is not in the clone', () => {
    expect(run(workspace, '--since', '2'.repeat(40))).toMatchObject({ status: 0, stdout: '-r\n' });
  });

  it('takes a base that starts with a dash for a name, and not for an option of git', () => {
    const made = run(workspace, '--base=--output=made');
    expect(made.status).toBe(3);
    expect(made.stderr).toContain('The clone has no commit --output=made.');
  });

  it("stops with git's own message where there is no repository", () => {
    rmSync(join(folder, '.git'), { recursive: true });
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(folder) };
    const stopped = spawnSync(process.execPath, [BIN, '--base', 'main'], {
      cwd: workspace,
      env,
      encoding: 'utf8',
    });
    expect(stopped.status).toBe(1);
    expect(stopped.stderr).toContain('not a git repository');
  });
});
