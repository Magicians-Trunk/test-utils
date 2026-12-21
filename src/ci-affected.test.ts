import { describe, expect, it } from 'vite-plus/test';
import { ciAffected, ciSelection } from './ci-affected.ts';
import type { CiEvent } from './ci-affected.ts';

/**
 * A lockfile shaped as pnpm writes it: the root, four packages, a SERVICE and a nested template.
 */
const lockfile = `lockfileVersion: '9.0'

overrides:
  vite@*: 'catalog:'

importers:

  .:
    devDependencies:
      '@magicians/config':
        specifier: workspace:*
        version: link:packages/@magicians/config

  packages/@example/agent-skills: {}

  packages/@example/server-kit:
    dependencies:
      zod:
        specifier: 'catalog:'
        version: 4.6.6

  packages/@example/server-kit/new-server/template:
    dependencies:
      '@example/server-kit':
        specifier: workspace:*
        version: link:../..

  packages/@magicians/config:
    devDependencies:
      typescript:
        specifier: 'catalog:'
        version: 6.0.3

  packages/scriv-tools: {}

  services/orders:
    dependencies:
      '@example/server-kit':
        specifier: workspace:*
        version: link:../../packages/@example/server-kit

packages:

  zod@4.6.6:
    resolution: {integrity: sha512-x}
`;

/** The folder of the Scrivener project that holds the docs. */
const DOCS_PROJECT = 'Docs.scriv';

const affected = (...files: string[]) =>
  ciAffected(files.join('\n') + '\n', lockfile, DOCS_PROJECT);

describe('ciAffected', () => {
  it('selects the package a changed file is in, with its dependents but never the root', () => {
    expect(affected('packages/scriv-tools/src/compile.ts')).toEqual({
      output: '--filter ...{./packages/scriv-tools} --filter !{.}',
      why: 'Changed packages and their dependents: packages/scriv-tools.',
    });
  });

  it('selects each changed package once, in folder order', () => {
    expect(
      affected(
        'services/orders/src/routes.ts',
        'packages/scriv-tools/src/compile.ts',
        'services/orders/chart/values.yaml',
      ).output,
    ).toBe('--filter ...{./packages/scriv-tools} --filter ...{./services/orders} --filter !{.}');
  });

  it('selects the package enclosing a nested one, whose files are its own too', () => {
    expect(affected('packages/@example/server-kit/new-server/template/src/main.ts').output).toBe(
      '--filter ...{./packages/@example/server-kit} --filter ...{./packages/@example/server-kit/new-server/template} --filter !{.}',
    );
  });

  it.each([
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json',
    'vite.config.ts',
    'tsconfig.json',
    '.node-version',
    '.github/workflows/ci.yml',
    '.aislop/ci-baseline.json',
    '.vite-hooks/pre-commit',
    'makefile',
    'magicians-trunk.config.json',
    'docs-map.jsonc',
  ])('runs every package when %s changes', (file) => {
    expect(affected('packages/scriv-tools/src/compile.ts', file)).toEqual({
      output: 'full',
      why: `Every package: ${file} is in no package.`,
    });
  });

  it('runs every package for a file in a folder that is no package', () => {
    expect(affected('services/book/main.ts').output).toBe('full');
  });

  it('never takes a folder for a package whose name it only starts with', () => {
    expect(affected('services/orders-extra/src/main.ts').output).toBe('full');
  });

  it.each([
    'README.md',
    'AGENTS.md',
    'docs/user-guide/install.md',
    'packages/scriv-tools/README.md',
    `${DOCS_PROJECT}/Files/Data/0A/content.rtf`,
  ])('checks no package when %s is the only change', (file) => {
    expect(affected(file)).toEqual({
      output: 'docs',
      why: 'No package: every changed file is documentation.',
    });
  });

  it('checks no package for a change of several docs', () => {
    expect(affected('AGENTS.md', 'services/orders/README.md', 'docs/README.md').output).toBe(
      'docs',
    );
  });

  it('selects only the code a change touches, whatever docs come with it', () => {
    expect(affected('docs/standards/publishing.md', 'services/orders/src/routes.ts').output).toBe(
      '--filter ...{./services/orders} --filter !{.}',
    );
  });

  it.each([
    ['a skill its package parses', 'services/orders/skills/use-orders/SKILL.md', 'services/orders'],
    [
      'an agent page its plugin parses',
      'packages/@example/agent-skills/plugin/agents/tooling.md',
      'packages/@example/agent-skills',
    ],
    [
      'a skill in a SERVICE plugin',
      'services/orders/skills-plugin/skills/use-orders/references/routes.md',
      'services/orders',
    ],
    ['a test fixture', 'packages/scriv-tools/test/fixtures/basic.md', 'packages/scriv-tools'],
    [
      'a template a generator copies',
      'packages/@example/server-kit/new-server/template/README.md',
      'packages/@example/server-kit',
    ],
  ])('selects the package for Markdown that is %s', (_input, file, folder) => {
    expect(affected(file).output).toContain(`--filter ...{./${folder}}`);
  });

  it('runs every package for a Scrivener project that is no package, other than the docs', () => {
    expect(affected('Other.scriv/Files/Data/0A/content.rtf').output).toBe('full');
  });

  it('runs every package when no changed files are given', () => {
    expect(ciAffected('', lockfile, DOCS_PROJECT)).toEqual({
      output: 'full',
      why: 'Every package: no changed files were given.',
    });
  });

  it('runs every package when the lockfile lists no packages', () => {
    expect(
      ciAffected('services/orders/src/routes.ts\n', "lockfileVersion: '9.0'\n", DOCS_PROJECT)
        .output,
    ).toBe('full');
  });
});

describe('ciSelection', () => {
  const before = '1111111111111111111111111111111111111111';
  /** A clone that holds only `before`, whose diffs all change scriv-tools. It records each range. */
  const select = (event: Partial<CiEvent>) => {
    const ranges: string[] = [];
    const selection = ciSelection(
      { name: 'push', baseRef: '', before, ...event },
      {
        hasCommit: (sha) => sha === before,
        changedFiles: (range) => {
          ranges.push(range);
          return 'packages/scriv-tools/src/compile.ts\n';
        },
      },
      lockfile,
      DOCS_PROJECT,
    );
    return { ...selection, ranges };
  };

  it('checks a pull request on what it changes against its base', () => {
    expect(select({ name: 'pull_request', baseRef: 'main' })).toEqual({
      output: '--filter ...{./packages/scriv-tools} --filter !{.}',
      why: 'Changed packages and their dependents: packages/scriv-tools.',
      ranges: ['origin/main...HEAD'],
    });
  });

  it("checks a push on every commit since the push's before commit", () => {
    expect(select({})).toEqual({
      output: '--filter ...{./packages/scriv-tools} --filter !{.}',
      why: 'Changed packages and their dependents: packages/scriv-tools.',
      ranges: [`${before}..HEAD`],
    });
  });

  it.each(['0000000000000000000000000000000000000000', ''])(
    'checks every package for a push with no commit before it (%j)',
    (none) => {
      expect(select({ before: none })).toEqual({
        output: 'full',
        why: 'Every package: the push has no commit before it to diff from.',
        ranges: [],
      });
    },
  );

  it("checks every package when the push's before commit is not in the clone", () => {
    const gone = '2222222222222222222222222222222222222222';
    expect(select({ before: gone })).toEqual({
      output: 'full',
      why: `Every package: the push's before commit ${gone} is not in the clone.`,
      ranges: [],
    });
  });

  it('checks every package on a nightly run', () => {
    expect(select({ name: 'schedule' })).toEqual({
      output: 'full',
      why: 'Every package: a schedule run checks everything.',
      ranges: [],
    });
  });
});
