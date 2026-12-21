import * as fs from 'node:fs';
import { join } from 'node:path';
import { runCommandLine } from '@magicians/command-line/run';
import { EXIT } from '@magicians/command-line/exit-codes';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { memory } from '../host-disk/host-disk.ts';
import { affectedPackages } from './affected-packages.ts';
import * as git from './git.ts';

vi.mock('node:fs', async (original) =>
  (await import('../host-disk/host-disk.ts')).memory.sync(await original()),
);
vi.mock('./git.ts');

/** The one commit of the clone, beside HEAD and origin/main. */
const BEFORE = '1111111111111111111111111111111111111111';
/** A lockfile as pnpm writes it with a document of its own first, and a folder that YAML quotes. */
const LOCKFILE = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}

---
lockfileVersion: '9.0'

importers:

  .:
    devDependencies: {}

  '@example/config': {}

  packages/notes:
    dependencies:
      '@example/config':
        specifier: workspace:*
        version: link:../../@example/config
`;

const workspace = join(memory.root, 'repository');

let out: string;
let err: string;

/** Runs the command with `args`, and gives its exit code. */
const run = (...args: string[]) => runCommandLine(affectedPackages, args);

beforeEach(() => {
  memory.reset();
  fs.mkdirSync(join(workspace, 'packages', 'notes'), { recursive: true });
  fs.writeFileSync(join(workspace, 'pnpm-workspace.yaml'), '');
  fs.writeFileSync(join(workspace, 'pnpm-lock.yaml'), LOCKFILE);
  vi.spyOn(process, 'cwd').mockReturnValue(workspace);
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    out += String(text);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    err += String(text);
    return true;
  });
  vi.mocked(git.prefixOf).mockReturnValue('');
  vi.mocked(git.hasCommit).mockImplementation((_, name) => [BEFORE, 'origin/main'].includes(name));
  vi.mocked(git.changedFiles).mockReset().mockReturnValue(['packages/notes/read.ts']);
});

describe('affected-packages', () => {
  it('prints the filters on stdout and the reason on stderr', async () => {
    expect(await run('--base', 'origin/main')).toBe(EXIT.done);
    expect(out).toBe('--filter ...{./packages/notes} --filter !{.}\n');
    expect(err).toBe('Changed packages and their dependents: packages/notes.\n');
  });

  it('reads what a branch changes since it left its base', async () => {
    await run('--base', 'origin/main');
    expect(git.changedFiles).toHaveBeenCalledExactlyOnceWith(workspace, 'origin/main...HEAD');
  });

  it('reads every change after a commit', async () => {
    await run('--since', BEFORE);
    expect(git.changedFiles).toHaveBeenCalledExactlyOnceWith(workspace, `${BEFORE}..HEAD`);
  });

  it.each([
    ['0'.repeat(40), 'the change has no commit before it'],
    ['', 'the change has no commit before it'],
    ['2'.repeat(40), `the clone has no commit ${'2'.repeat(40)}`],
  ])('prints -r after a commit that is not there (%j)', async (since, why) => {
    expect(await run('--since', since)).toBe(EXIT.done);
    expect(out).toBe('-r\n');
    expect(err).toBe(`Every package: ${why}.\n`);
    expect(git.changedFiles).not.toHaveBeenCalled();
  });

  it('prints none when the patterns ignore the whole change', async () => {
    vi.mocked(git.changedFiles).mockReturnValue(['README.md', 'packages/notes/guide.md']);
    expect(await run('--base', 'origin/main', '--ignore', 'docs/,*.md')).toBe(EXIT.done);
    expect(out).toBe('none\n');
  });

  it('takes a pattern with spaces around it', async () => {
    vi.mocked(git.changedFiles).mockReturnValue(['README.md', 'packages/notes/SKILL.md']);
    await run('--base', 'origin/main', '--ignore', ' *.md , !SKILL.md ');
    expect(out).toBe('--filter ...{./packages/notes} --filter !{.}\n');
  });

  it('prints the selection as JSON, with nothing on stderr', async () => {
    vi.mocked(git.changedFiles).mockReturnValue(['@example/config/index.ts']);
    expect(await run('--base', 'origin/main', '--json')).toBe(EXIT.done);
    expect(JSON.parse(out)).toEqual({
      selection: 'some',
      reason: 'Changed packages and their dependents: @example/config.',
      packages: ['@example/config'],
      arguments: ['--filter', '...{./@example/config}', '--filter', '!{.}'],
    });
    expect(err).toBe('');
  });

  it('finds the workspace from a folder in it', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(join(workspace, 'packages', 'notes'));
    await run('--base', 'origin/main');
    expect(git.changedFiles).toHaveBeenCalledExactlyOnceWith(workspace, 'origin/main...HEAD');
    expect(out).toBe('--filter ...{.} --filter !{../..}\n');
  });

  it('selects every package in a workspace whose lockfile names none', async () => {
    fs.writeFileSync(join(workspace, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    await run('--base', 'origin/main');
    expect(out).toBe('-r\n');
  });
});

describe('an error of affected-packages', () => {
  it.each([[[]], [['--base', 'origin/main', '--since', BEFORE]]])(
    'says that it needs either --base or --since, for %j',
    async (args) => {
      expect(await run(...args)).toBe(EXIT.usage);
      expect(err).toContain('affected-packages needs either --base or --since, and not both.');
      expect(out).toBe('');
    },
  );

  it('says that a base has no value', async () => {
    expect(await run('--base', '')).toBe(EXIT.usage);
    expect(err).toContain('--base has no value. Give it a branch or a commit.');
  });

  it('names a base that the clone does not have', async () => {
    expect(await run('--base', 'origin/gone', '--json')).toBe(EXIT.notFound);
    expect(JSON.parse(err)).toMatchObject({
      message: 'The clone has no commit origin/gone. Fetch it, or give a different one.',
    });
  });

  it('says that there is no workspace', async () => {
    fs.rmSync(join(workspace, 'pnpm-workspace.yaml'));
    expect(await run('--base', 'origin/main')).toBe(EXIT.notFound);
    expect(err).toContain(`No folder from ${workspace} up has a pnpm-workspace.yaml.`);
  });

  it('says that the workspace has no lockfile', async () => {
    fs.rmSync(join(workspace, 'pnpm-lock.yaml'));
    expect(await run('--base', 'origin/main')).toBe(EXIT.notFound);
    expect(err).toContain('has no pnpm-lock.yaml. Run pnpm install to make it.');
  });

  it('names a lockfile that is not YAML', async () => {
    fs.writeFileSync(join(workspace, 'pnpm-lock.yaml'), 'importers: [\n');
    expect(await run('--base', 'origin/main')).toBe(EXIT.failed);
    expect(err).toContain(`${join(workspace, 'pnpm-lock.yaml')} is not a lockfile that pnpm wrote`);
  });
});
