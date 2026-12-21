/**
 * The TypeScript idioms of this repository, with the real slop check and the repository's
 * `.aislop/config.yml`. For each idiom that an aislop rule keeps, a small sample breaks it, and the
 * rule must report it. A file that keeps every idiom must get no
 * finding. aislop's rules run only in aislop, so only this check shows that the config turns each
 * one on.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

/** The slop check's config, by its path from the repository's root. */
const CONFIG = join('.aislop', 'config.yml');

/** The nearest folder from `folder` up that holds the slop check's config. */
function rootFrom(folder: string): string {
  if (existsSync(join(folder, CONFIG))) {
    return folder;
  }
  if (dirname(folder) === folder) {
    throw new Error(`No folder above this check holds ${CONFIG}.`);
  }
  return rootFrom(dirname(folder));
}

/** The repository's root, which holds the slop check and its config. */
const ROOT = rootFrom(import.meta.dirname);
/** The exit statuses of a slop check that ran: 0 when it found nothing, and 1 when it found some. */
const RAN = new Set([0, 1]);

/** A sample that breaks one idiom: its files, and the rules that must report them. */
interface Sample {
  idiom: string;
  files: Record<string, string>;
  rules: string[];
}

/** One finding, as the check reads it from aislop's JSON: the file, and the rule that reported it. */
interface Finding {
  file: string;
  rule: string;
}

/**
 * Files that keep every idiom, in each form that the idioms allow. The slop check must find nothing in them, in any of these forms. They hold an inline
 * callback of one expression, and a closure that captures a value for each call. They hold a
 * module-level arrow of one expression, and an arrow whose const carries a type. They hold a
 * double-quoted string that holds a single quote, and numbers in a module-level const's value. The
 * entry file names each export.
 */
const KEPT = {
  'kept.ts': [
    '/** A name that a sample imports. */',
    'export interface Kept {',
    '  name: string;',
    '}',
    '',
    '/** The name that a sample imports. */',
    "export const kept: Kept = { name: 'kept' };",
    '',
    '/** A word that holds a single quote. */',
    'export const contraction = "isn\'t";',
    '',
    '/** The largest size, in bytes: a module-level const names the numbers in its value. */',
    'export const LARGEST = 48 * 1024;',
    '',
    '/** Each name, doubled. */',
    'export function doubled(names: string[]): string[] {',
    '  return names.map((name) => name + name);',
    '}',
    '',
    '/** Each name, with a count of the names said before it. */',
    'export function counted(names: string[]): string[] {',
    '  let said = 0;',
    '  return names.map((name) => {',
    '    said += 1;',
    '    return `${name} ${said}`;',
    '  });',
    '}',
    '',
    '/** A name, said twice. */',
    'export const twice = (name: string): string => name + name;',
    '',
    '/** A function that turns a name into another. */',
    'export type Naming = (name: string) => string;',
    '',
    '/** A name, said aloud. */',
    'export const loud: Naming = (name) => {',
    '  const shouted = name.toUpperCase();',
    '  return shouted;',
    '};',
    '',
  ].join('\n'),
  'entry.ts': "export { kept } from './kept.ts';\nexport type { Kept } from './kept.ts';\n",
};

/** The samples that the slop check reports. */
const SAMPLES: Sample[] = [
  {
    idiom: 'Nothing redefines a type when one is available from an owning source',
    files: {
      'owned.ts':
        '/** A size. */\nexport interface Measure {\n  name: string;\n  size: number;\n}\n',
      'copied.ts':
        '/** A size. */\nexport interface Measure {\n  name: string;\n  size: number;\n}\n',
    },
    rules: ['ai-slop/duplicate-type-declaration'],
  },
  {
    idiom: 'No `as unknown as`',
    files: {
      'as-unknown.ts':
        '/** The text as a size. */\nexport function sizeOf(text: string): number {\n  return text as unknown as number;\n}\n',
    },
    rules: ['ai-slop/double-type-assertion'],
  },
  {
    idiom: 'Self-documenting naming',
    files: {
      'vague.ts':
        '/** The length of a name, and one. */\nexport function lengthOf(name: string): number {\n  const data2 = name.length;\n  return data2 + 1;\n}\n',
    },
    rules: ['ai-slop/generic-naming'],
  },
  {
    idiom: 'Human-readable documentation matters',
    files: {
      'narrated.ts': [
        '/** The length of a name, and one. */',
        'export function lengthOf(name: string): number {',
        '  // First, we get the length of the name.',
        '  // Then we add one to it.',
        '  // Finally, we return the result.',
        '  const length = name.length;',
        '  // Increment the length',
        '  return length + 1;',
        '}',
        '',
      ].join('\n'),
    },
    rules: ['ai-slop/narrative-comment', 'ai-slop/trivial-comment'],
  },
];

/** A new folder in TMPDIR that holds the files given. */
function folderOf(files: Record<string, string>): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'slop-idioms-live-')));
  for (const [name, code] of Object.entries(files)) {
    writeFileSync(join(folder, name), code);
  }
  return folder;
}

/**
 * The slop check's findings in a folder, with the repository's `.aislop/config.yml`. The folder is
 * no git repository, and git looks for none above it, so aislop reads every file in it from disk.
 * Its baseline, `.aislop/ci-baseline.json`, is the folder's own, which does not exist, so it accepts
 * no finding. A check that could not start, or stopped on an error of its own, fails this one.
 */
function slopChecked(folder: string): Finding[] {
  mkdirSync(join(folder, '.aislop'));
  copyFileSync(join(ROOT, CONFIG), join(folder, CONFIG));
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'idioms', type: 'module' }));
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(folder) };
  const result = spawnSync('vp', ['exec', 'aislop', 'ci', folder], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status === null || !RAN.has(result.status)) {
    throw new Error(`aislop stopped with ${result.status}: ${result.stderr}`);
  }
  const output = result.stdout;
  const start = output.indexOf('{');
  if (start === -1) {
    throw new Error(`No JSON in aislop's output: ${output}`);
  }
  const { diagnostics }: { diagnostics: { filePath: string; rule: string }[] } = JSON.parse(
    output.slice(start),
  );
  return diagnostics.map((each) => ({ file: each.filePath, rule: each.rule }));
}

/** The rules that report the files given, once each, in order. */
function rulesOf(findings: Finding[], files: object): string[] {
  const rules = findings.filter((finding) => finding.file in files).map((finding) => finding.rule);
  return [...new Set(rules)].toSorted();
}

describe('the slop check keeps the TypeScript idioms', () => {
  let folder: string | undefined;
  let findings: Finding[];
  beforeAll(() => {
    folder = folderOf(
      Object.fromEntries([
        ...Object.entries(KEPT),
        ...SAMPLES.flatMap((sample) => Object.entries(sample.files)),
      ]),
    );
    findings = slopChecked(folder);
  });
  afterAll(() => {
    if (folder !== undefined) {
      rmSync(folder, { recursive: true });
    }
  });

  it.each(SAMPLES)('"$idiom"', (sample) => {
    expect(rulesOf(findings, sample.files)).toEqual(sample.rules.toSorted());
  });

  it('reports nothing in the files that keep every idiom', () => {
    expect(rulesOf(findings, KEPT)).toEqual([]);
  });
});
