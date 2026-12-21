# @magicians/test-utils
The shared test tooling of a workspace: the host guard, disks and git repositories in memory, and the CI filter that picks the packages a change affects. A test that uses it starts no process, reaches none of the host's trust, and waits on no real disk. Use it in the tests of a package that reads or writes files, runs host tools, or makes git repositories.

## Install @magicians/test-utils
The package is not on npm. Install it from its public Git repository, [Magicians-Trunk/test-utils](https://github.com/Magicians-Trunk/test-utils). It is a dev dependency, since only tests use it:
```
pnpm add -D github:Magicians-Trunk/test-utils
```
pnpm builds a package from a Git repository only when `allowBuilds` in `pnpm-workspace.yaml` names the package at its commit. pnpm stops, and prints the entry to add. Add the entry. Then run the command again.

## Concepts
This page uses these terms:

* Host guard - the switch that keeps a run away from the host's trust: its keychain, its trust store, the administrator, LaunchAgents, Homebrew, winget and Time Machine. `@magicians/command-line/host-guard` holds it, with its stand-ins, since code outside tests asks it too (see: @magicians/command-line, Guard the host).
* Guarded run - a process in which a call turned the host guard on. It stays on until the process ends.
* Stand-in - the answer that a guarded run gives in place of a host tool. It answers `brew --version`, `winget --version`, a trust or removal of a certificate, and a folder kept out of Time Machine, and changes nothing. It refuses every other command that reaches the host's trust.
* Disk in memory - a folder tree in memory, which a test puts in the place of `node:fs` and `node:fs/promises`. `memoryNodeFs` of [`@magicians/filesystem`](https://github.com/Magicians-Trunk/filesystem) holds it, and answers as node does.
* Docs project - the folder of the Scrivener project that holds a repository's docs.

## What it holds
Each part is an export of the package. The [reference](https://magicianstrunk.org/test-utils/reference/api) gives each export, from its TSDoc.

* [`@magicians/test-utils/host-guard`](https://magicianstrunk.org/test-utils/reference/api/host-guard) - [`guardHost`](https://magicianstrunk.org/test-utils/reference/api/host-guard/functions/guardHost), which turns the host guard on for a test file and takes a function that hears each action left alone.
* [`@magicians/test-utils/memory-fs`](https://magicianstrunk.org/test-utils/reference/api/memory-fs) - [`memoryFs`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/functions/memoryFs), a disk in memory with only its top folder. Its [`calls`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/classes/MemoryFs#calls) stand in for `node:fs/promises`, and its [`syncCalls`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/classes/MemoryFs#synccalls) for `node:fs`. Its helpers make and check a test's files, such as a new folder or the text of a file. [`refused`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/functions/refused) makes the error of a call that a test makes fail.
* [`@magicians/test-utils/memory-disk`](https://magicianstrunk.org/test-utils/reference/api/memory-disk) - [`MemoryDisk`](https://magicianstrunk.org/test-utils/reference/api/memory-disk/classes/MemoryDisk), a disk in memory under one made-up folder. Its folder is an absolute path. A call on a path under the folder works in memory, in each form that node takes a path. So does a look at a folder above it, or at a name in one, but a call that makes such a name fails. Any other call reaches the module that it wraps, so a test still reads the files that it ships with. `cp`, `copyFile` and `copyFileSync` also copy from the real disk into memory. Such a `cp` follows `recursive`, `filter`, `force` and `errorOnExist`, and fails any other option by its name. A copy, a rename or a hard link out of memory fails. The classes of `node:fs`, such as `WriteStream`, stay those of the real module, so a `new WriteStream` writes on the real disk.
* [`@magicians/test-utils/memory-repos`](https://magicianstrunk.org/test-utils/reference/api/memory-repos) - [`memoryRepos`](https://magicianstrunk.org/test-utils/reference/api/memory-repos/functions/memoryRepos), the [helpers](https://magicianstrunk.org/test-utils/reference/api/memory-repos/interfaces/MemoryRepos) that make git repositories with isomorphic-git on a disk from `memoryFs`. They make a repository, its commits, a linked worktree, a folder in no repository, and a repository whose objects are all in one pack. [`TEST_AUTHOR`](https://magicianstrunk.org/test-utils/reference/api/memory-repos/variables/TEST_AUTHOR) makes each commit, so a commit's id is always the same.
* [`@magicians/test-utils/test-disk`](https://magicianstrunk.org/test-utils/reference/api/test-disk) - [the disk in memory of a test file](https://magicianstrunk.org/test-utils/reference/api/test-disk/variables/memory), from `memoryFs`, with the helpers of `memoryRepos` on it.
* [`@magicians/test-utils/host-disk`](https://magicianstrunk.org/test-utils/reference/api/host-disk) - [the disk in memory of a test file](https://magicianstrunk.org/test-utils/reference/api/host-disk/variables/memory), a `MemoryDisk` under the folder `/memory-disk`.
* [`@magicians/test-utils/disk-repos`](https://magicianstrunk.org/test-utils/reference/api/disk-repos) - [`initRepo`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/initRepo), [`stage`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/stage) and [`commitFiles`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/commitFiles), which make git repositories with isomorphic-git on the disk that `node:fs/promises` is. A test file that puts a disk in memory in its place has them in memory.

The CI filter is a script, `src/ci-affected-main.ts`, and no export. CI runs it with the docs project as its one argument. It prints `full`, `docs`, or one `vp run` filter for each changed package and its dependents. A change to only Markdown or the docs project selects no package. A file in no package selects every package.
CI runs two more scripts of the package, each with no export. `src/ci-tested-main.ts` prints `true` when a passed CI run tested the tree of the pushed commit, and `false` when not. `src/ci-test-steps-main.ts` fails when CI's Test steps miss a tested package, or run out of dependency order.
The package's live check, `live/slop-idioms.live.ts`, runs the slop check with the repository's `.aislop/config.yml` on samples that break the TypeScript idioms. It shows that the config turns on each aislop rule that holds one. To run it, run this command from the repository's root:
```
vp run live:check --project test-utils
```

## Guard a test
Turn the host guard on at the top of a test file, before the code under test runs a host tool:
```
import { guardHost } from '@magicians/test-utils/host-guard';

guardHost(() => {});
```
From there, a call that reaches the host's trust throws `HostRefused`, and the test fails where it would touch the host.

## Test on a disk in memory
The file `notes.test.ts` puts the disk of a test file in the place of `node:fs/promises`, and checks a write:
```
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { memory } from '@magicians/test-utils/test-disk';

vi.mock('node:fs/promises', async () => (await import('@magicians/test-utils/test-disk')).memory.calls);

it('writes the notes', async () => {
  const folder = memory.folder();
  await writeFile(join(folder, 'notes.txt'), 'one');
  expect(memory.text(join(folder, 'notes.txt'))).toBe('one');
});
```
The command `vp test notes.test.ts` runs the test. Each test file has a disk of its own, and `memory.folder()` gives each test a new folder on it.

## Develop @magicians/test-utils
Run each check in the package folder. To lint the code, run this command:
```
vp run lint
```
To check the types, run this command:
```
vp run typecheck
```
To run the tests, run this command. The tests need 100% coverage.
```
vp run test
```
To build the package, run this command:
```
vp run build
```
The build writes the JavaScript and the types of each export into `dist`. A copy of the package that pnpm installs from Git builds `dist` when it installs.
To find unused files, exports and dependencies, run this command:
```
vp run knip
```
To make the reference in the package, run `vp run docs:reference`. It writes the reference from the TSDoc of each export into `docs/reference/api`.

## License
Apache-2.0.
