import { describe, expect, it } from 'vite-plus/test';
import { dependencyNames, testStepProblems, testSteps } from './ci-test-steps.ts';

/** A workflow's Test steps, as `.github/workflows/ci.yml` writes them, for `names` in order. */
const workflow = (...names: string[]) =>
  [
    'jobs:',
    '  check:',
    '    steps:',
    '      - name: Typecheck',
    '        run: vp run --concurrency-limit 3 -r typecheck',
    ...names.flatMap((name) => [
      `      - name: Test ${name}`,
      `        if: \${{ contains(steps.affected.outputs.tested, ' ${name} ') }}`,
      `        run: vp run --concurrency-limit 1 --filter ${name} test`,
    ]),
    '      - name: Build',
    '        run: vp run -r build',
  ].join('\n');

/** A made-up workspace: a library, a tool on it, and an app on both. */
const workspace = [
  { name: '@example/app', dependencies: ['@example/tool', '@example/library', 'vue'] },
  { name: '@example/library', dependencies: ['zod'] },
  { name: '@example/tool', dependencies: ['@example/library'] },
];

describe('dependencyNames', () => {
  it('lists the packages of every dependency field, and none of the other fields', () => {
    const manifest = {
      name: '@example/app',
      scripts: { test: 'vp test' },
      dependencies: { '@example/library': 'workspace:*' },
      devDependencies: { '@example/tool': 'workspace:*' },
      peerDependencies: { vue: 'catalog:' },
      optionalDependencies: { fsevents: '2.3.3' },
    };
    expect(dependencyNames(JSON.stringify(manifest))).toEqual([
      '@example/library',
      '@example/tool',
      'vue',
      'fsevents',
    ]);
  });

  it('lists none for a package with no dependencies', () => {
    expect(dependencyNames('{"name":"@example/library"}')).toEqual([]);
  });
});

describe('testSteps', () => {
  it("reads the Test steps' packages in the workflow's order, and no other step", () => {
    expect(testSteps(workflow('@example/library', 'scriv-tools'))).toEqual([
      '@example/library',
      'scriv-tools',
    ]);
  });
});

describe('testStepProblems', () => {
  const tested = ['@example/library', '@example/tool', '@example/app'];

  it('finds nothing wrong when each step comes after the steps of what it uses', () => {
    const steps = workflow('@example/library', '@example/tool', '@example/app');
    expect(testStepProblems(steps, workspace, tested)).toEqual([]);
  });

  it('names each step that comes before a package it depends on', () => {
    const steps = workflow('@example/app', '@example/tool', '@example/library');
    expect(testStepProblems(steps, workspace, tested)).toEqual([
      'Test @example/app comes before Test @example/tool, which it depends on, in .github/workflows/ci.yml',
      'Test @example/app comes before Test @example/library, which it depends on, in .github/workflows/ci.yml',
      'Test @example/tool comes before Test @example/library, which it depends on, in .github/workflows/ci.yml',
    ]);
  });

  it('names a tested package with no Test step', () => {
    const steps = workflow('@example/library', '@example/app');
    expect(testStepProblems(steps, workspace, tested)).toEqual([
      '@example/tool has no Test step in .github/workflows/ci.yml',
    ]);
  });

  it('checks the order of every step, also of the packages that this run does not test', () => {
    const steps = workflow('@example/tool', '@example/library');
    expect(testStepProblems(steps, workspace, [])).toEqual([
      'Test @example/tool comes before Test @example/library, which it depends on, in .github/workflows/ci.yml',
    ]);
  });
});
