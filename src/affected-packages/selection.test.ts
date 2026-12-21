import { describe, expect, it } from 'vite-plus/test';
import { selectionOf } from './selection.ts';

/** The folders of a workspace: four packages, a SERVICE and a template in one of the packages. */
const folders = [
  'packages/@example/agent-skills',
  'packages/@example/server-kit',
  'packages/@example/server-kit/new-server/template',
  'packages/@example/config',
  'packages/notes',
  'services/orders',
];

/** Patterns for docs, with the Markdown that a package reads as its input taken back. */
const DOCS = [
  'Docs.scriv/',
  '*.md',
  '!SKILL.md',
  '!**/fixtures/**',
  '!**/template/**',
  '!**/plugin/**',
];

/** A change in a workspace at the top of its repository, for a command that runs there. */
const AT_TOP = { folders, prefix: '', at: '', ignored: DOCS };

const affected = (...files: string[]) => selectionOf({ ...AT_TOP, files });

/** The selection for files of a repository whose workspace is its folder `web`. */
const inFolder = (...files: string[]) => selectionOf({ ...AT_TOP, files, prefix: 'web/' });

describe('selectionOf', () => {
  it('selects the package a changed file is in, with its dependents but never the top folder', () => {
    expect(affected('packages/notes/src/read.ts')).toEqual({
      selection: 'some',
      reason: 'Changed packages and their dependents: packages/notes.',
      packages: ['packages/notes'],
      arguments: ['--filter', '...{./packages/notes}', '--filter', '!{.}'],
    });
  });

  it('selects each changed package once, in folder order', () => {
    expect(
      affected(
        'services/orders/src/routes.ts',
        'packages/notes/src/read.ts',
        'services/orders/chart/values.yaml',
      ).packages,
    ).toEqual(['packages/notes', 'services/orders']);
  });

  it('selects the package around a nested one, whose files are its own too', () => {
    expect(
      affected('packages/@example/server-kit/new-server/template/src/main.ts').packages,
    ).toEqual(['packages/@example/server-kit', 'packages/@example/server-kit/new-server/template']);
  });

  it.each(['pnpm-lock.yaml', 'package.json', '.github/workflows/ci.yml', 'services/book/main.ts'])(
    'selects every package for %s, which is in no package',
    (file) => {
      expect(affected('packages/notes/src/read.ts', file)).toEqual({
        selection: 'every',
        reason: `Every package: ${file} is in no package.`,
        packages: [],
        arguments: ['-r'],
      });
    },
  );

  it('never takes a folder for a package whose name it only starts with', () => {
    expect(affected('services/orders-extra/src/main.ts').selection).toBe('every');
  });

  it('selects every package for a change with no files', () => {
    expect(affected()).toMatchObject({
      selection: 'every',
      reason: 'Every package: the change has no files.',
    });
  });

  it('selects every package when the workspace has none by name', () => {
    expect(selectionOf({ ...AT_TOP, files: ['src/a.ts'], folders: [] }).selection).toBe('every');
  });
});

describe('the ignored changes', () => {
  it.each([
    'README.md',
    '.github/pull_request_template.md',
    'packages/notes/README.md',
    'Docs.scriv/Files/Data/0A/content.rtf',
  ])('select no package when %s is the only change', (file) => {
    expect(affected(file)).toEqual({
      selection: 'none',
      reason: 'No package: the command ignores every changed file.',
      packages: [],
      arguments: [],
    });
  });

  it('leave the other files of the change, which select their packages', () => {
    expect(affected('docs/guide.md', 'services/orders/src/routes.ts').packages).toEqual([
      'services/orders',
    ]);
  });

  it.each([
    ['services/orders/skills/use-orders/SKILL.md', 'services/orders'],
    ['packages/@example/agent-skills/plugin/agents/tooling.md', 'packages/@example/agent-skills'],
    ['packages/notes/test/fixtures/basic.md', 'packages/notes'],
    ['packages/@example/server-kit/new-server/template/README.md', 'packages/@example/server-kit'],
  ])('do not hold %s, which a pattern takes back', (file, folder) => {
    expect(affected(file).packages).toContain(folder);
  });

  it.each([
    [['docs/', '!docs/fixtures/'], 'none'],
    [['docs/*', '!docs/fixtures/'], 'some'],
  ])(
    'take back a file in an ignored folder only by its contents (%j gives %s)',
    (ignored, kind) => {
      const change = {
        ...AT_TOP,
        files: ['docs/fixtures/a.md'],
        folders: ['docs/fixtures'],
        ignored,
      };
      expect(selectionOf(change).selection).toBe(kind);
    },
  );

  it('tell capital letters from small ones', () => {
    expect(affected('packages/notes/README.MD').packages).toEqual(['packages/notes']);
  });

  it('are none without patterns, so Markdown selects its package', () => {
    const change = { ...AT_TOP, files: ['packages/notes/README.md'], ignored: [] };
    expect(selectionOf(change).packages).toEqual(['packages/notes']);
  });
});

describe('a workspace in a folder of the git repository', () => {
  it('gives its packages from its own top folder', () => {
    expect(inFolder('web/packages/notes/src/read.ts')).toMatchObject({
      packages: ['packages/notes'],
      arguments: ['--filter', '...{./packages/notes}', '--filter', '!{.}'],
    });
  });

  it('selects every package for a file beside it, unless a pattern matches the file', () => {
    expect(inFolder('packages/notes/src/read.ts').selection).toBe('every');
    expect(inFolder('README.md').selection).toBe('none');
  });
});

describe('a command that runs in a folder of the workspace', () => {
  it.each([
    ['packages/notes', '...{.}', '!{../..}'],
    ['packages/notes/src', '...{..}', '!{../../..}'],
    ['packages', '...{./notes}', '!{..}'],
    ['services/orders', '...{../../packages/notes}', '!{../..}'],
  ])('gives each filter from %s, and the packages from the top', (at, changed, top) => {
    expect(selectionOf({ ...AT_TOP, files: ['packages/notes/a.ts'], at })).toMatchObject({
      packages: ['packages/notes'],
      arguments: ['--filter', changed, '--filter', top],
    });
  });
});

describe('a changed package in a folder that a shell or a filter reads in its own way', () => {
  it.each([
    'a b',
    'x --version',
    'a\tb',
    'a{b',
    'a}b',
    'a*b',
    'a?b',
    'a[b',
    'a]b',
    'a(b',
    'a)b',
    'a,b',
    'a$b',
    'a\\b',
  ])('selects every package for %j', (folder) => {
    expect(
      selectionOf({
        ...AT_TOP,
        files: [`${folder}/a.ts`, 'packages/notes/a.ts'],
        folders: ['packages/notes', folder],
      }),
    ).toEqual({
      selection: 'every',
      reason: `Every package: the name of the folder ${folder} has a character that a filter cannot hold.`,
      packages: [],
      arguments: ['-r'],
    });
  });

  it.each(['@example/a-b_c.d', 'caf\u00e9', 'cafe\u0301'])(
    'selects the package for %j',
    (folder) => {
      expect(
        selectionOf({ ...AT_TOP, files: [`${folder}/a.ts`], folders: [folder] }).packages,
      ).toEqual([folder]);
    },
  );

  it('selects only the changed packages when no changed one is in such a folder', () => {
    expect(
      selectionOf({ ...AT_TOP, files: ['packages/notes/a.ts'], folders: ['packages/notes', 'a b'] })
        .packages,
    ).toEqual(['packages/notes']);
  });
});

describe('a submodule', () => {
  it('that is a package itself selects that package', () => {
    expect(affected('packages/notes').packages).toEqual(['packages/notes']);
  });
});
