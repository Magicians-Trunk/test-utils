/**
 * Checks CI's Test steps in `.github/workflows/ci.yml`. CI tests one package a step, in dependency
 * order, so a package's tests run only after the tests of each package that it uses. Each tested
 * package needs a step of its own, and no step may come before a step of a package that it uses.
 */

/** A workspace package, with the names of every package in its `package.json` dependencies. */
export interface WorkspacePackage {
  name: string;
  dependencies: string[];
}

/** The fields of `package.json` that list dependencies. */
const dependencyFields = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** The names of every dependency in the `package.json` text `json`. */
export function dependencyNames(json: string): string[] {
  const manifest: Partial<Record<string, Record<string, string>>> = JSON.parse(json);
  return dependencyFields.flatMap((field) => Object.keys(manifest[field] ?? {}));
}

const testStep = /^ {8}run: vp run --concurrency-limit 1 --filter (\S+) test$/gm;

/** The packages of the workflow's Test steps, in the workflow's order. */
export const testSteps = (workflow: string): string[] =>
  Array.from(workflow.matchAll(testStep), (match) => String(match[1]));

/**
 * What is wrong with the Test steps of `workflow`: a package in `tested` with no step, and a step
 * that comes before the step of a workspace package that it uses. An empty list means none.
 */
export function testStepProblems(
  workflow: string,
  workspace: WorkspacePackage[],
  tested: string[],
): string[] {
  const steps = testSteps(workflow);
  const position = new Map(steps.map((name, index) => [name, index]));
  const problems = tested
    .filter((name) => !position.has(name))
    .map((name) => `${name} has no Test step in .github/workflows/ci.yml`);
  for (const { name, dependencies } of workspace) {
    const at = position.get(name);
    if (at === undefined) {
      continue;
    }
    for (const dependency of dependencies) {
      const dependencyAt = position.get(dependency);
      if (dependencyAt !== undefined && dependencyAt > at) {
        problems.push(
          `Test ${name} comes before Test ${dependency}, which it depends on, in .github/workflows/ci.yml`,
        );
      }
    }
  }
  return problems;
}
