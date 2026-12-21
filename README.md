# @magicians/test-utils

The shared test tooling of a workspace: the host guard, disks and git repositories in memory, and a command that lists the packages a change affects. A test that uses it starts no process, reaches none of the host's trust, and waits on no real disk. Use it in the tests of a package that reads or writes files, runs host tools, or makes git repositories. Use the command in the CI of a pnpm workspace.

## Install @magicians/test-utils

Install the package from npm. It is a dev dependency, since only tests and CI use it:

```
pnpm add -D @magicians/test-utils
```

## Concepts

This page uses these terms:

* Host guard - the switch that keeps a run away from the host's trust: its keychain, its trust store, the administrator, LaunchAgents, Homebrew, winget and Time Machine. `@magicians/command-line/host-guard` holds it, with its stand-ins, since code outside tests asks it too (see: @magicians/command-line, Guard the host).
* Guarded run - a process in which a call turned the host guard on. It stays on until the process ends.
* Stand-in - the answer that a guarded run gives in place of a host tool. It answers `brew --version`, `winget --version`, a trust or removal of a certificate, and a folder kept out of Time Machine, and changes nothing. It refuses every other command that reaches the host's trust.
* Disk in memory - a folder tree in memory, which a test puts in the place of `node:fs` and `node:fs/promises`. `memoryNodeFs` of [`@magicians/filesystem`](https://github.com/Magicians-Trunk/filesystem) holds it, and answers as node does.
* Change - the files that differ between two commits of a git repository.
* Dependent - a package of the workspace that depends on a different one, directly or through others.

## What it holds

Each part but the command `affected-packages` is an export of the package. The [reference](https://magicianstrunk.org/test-utils/reference/api) gives each export, from its TSDoc.

* [`@magicians/test-utils/host-guard`](https://magicianstrunk.org/test-utils/reference/api/host-guard) - [`guardHost`](https://magicianstrunk.org/test-utils/reference/api/host-guard/functions/guardHost), which turns the host guard on for a test file and takes a function that hears each action left alone.
* [`@magicians/test-utils/memory-fs`](https://magicianstrunk.org/test-utils/reference/api/memory-fs) - [`memoryFs`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/functions/memoryFs), a disk in memory with only its top folder. Its [`calls`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/classes/MemoryFs#calls) stand in for `node:fs/promises`, and its [`syncCalls`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/classes/MemoryFs#synccalls) for `node:fs`. Its helpers make and check a test's files, such as a new folder or the text of a file. [`refused`](https://magicianstrunk.org/test-utils/reference/api/memory-fs/functions/refused) makes the error of a call that a test makes fail.
* [`@magicians/test-utils/memory-disk`](https://magicianstrunk.org/test-utils/reference/api/memory-disk) - [`MemoryDisk`](https://magicianstrunk.org/test-utils/reference/api/memory-disk/classes/MemoryDisk), a disk in memory under one made-up folder. Its folder is an absolute path. A call on a path under the folder works in memory, in each form that node takes a path. So does a look at a folder above it, or at a name in one, but a call that makes such a name fails. Any other call reaches the module that it wraps, so a test still reads the files that it ships with. `cp`, `copyFile` and `copyFileSync` also copy from the real disk into memory. Such a `cp` follows `recursive`, `filter`, `force` and `errorOnExist`, and fails any other option by its name. A copy, a rename or a hard link out of memory fails.
* [`@magicians/test-utils/memory-repos`](https://magicianstrunk.org/test-utils/reference/api/memory-repos) - [`memoryRepos`](https://magicianstrunk.org/test-utils/reference/api/memory-repos/functions/memoryRepos), the [helpers](https://magicianstrunk.org/test-utils/reference/api/memory-repos/interfaces/MemoryRepos) that make git repositories with isomorphic-git on a disk from `memoryFs`. They make a repository, its commits, a linked worktree, a folder in no repository, and a repository whose objects are all in one pack. [`TEST_AUTHOR`](https://magicianstrunk.org/test-utils/reference/api/memory-repos/variables/TEST_AUTHOR) makes each commit, so a commit's id is always the same.
* [`@magicians/test-utils/test-disk`](https://magicianstrunk.org/test-utils/reference/api/test-disk) - [the disk in memory of a test file](https://magicianstrunk.org/test-utils/reference/api/test-disk/variables/memory), from `memoryFs`, with the helpers of `memoryRepos` on it.
* [`@magicians/test-utils/host-disk`](https://magicianstrunk.org/test-utils/reference/api/host-disk) - [the disk in memory of a test file](https://magicianstrunk.org/test-utils/reference/api/host-disk/variables/memory), a `MemoryDisk` under the folder `/memory-disk`.
* [`@magicians/test-utils/disk-repos`](https://magicianstrunk.org/test-utils/reference/api/disk-repos) - [`initRepo`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/initRepo), [`stage`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/stage) and [`commitFiles`](https://magicianstrunk.org/test-utils/reference/api/disk-repos/functions/commitFiles), which make git repositories with isomorphic-git on the disk that `node:fs/promises` is. A test file that puts a disk in memory in its place has them in memory.

The command [`affected-packages`](#select-the-packages-that-a-change-affects) lists the packages that a change affects.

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

## Select the packages that a change affects

The command `affected-packages` runs in any pnpm workspace that is in a git repository. It prints the arguments that select the changed packages and their dependents, for `pnpm` or `vp run`. So the CI of the workspace can check only what a change affects:

1. In CI, get the whole history of the repository, such as with `fetch-depth: 0` in `actions/checkout`. The command reads the change from it.
2. Run the command in the workspace, with the start of the change.
3. Give what it prints to `pnpm` or `vp run`, unless it prints `none`.

This script, for `sh` or `bash`, runs the tests that a pull request into `main` affects:

```
selection=$(pnpm exec affected-packages --base origin/main --ignore '*.md') || exit
if [ "$selection" != none ]; then
  pnpm $selection run test
fi
```

When the command fails, such as in a clone that does not have the whole history, `|| exit` stops the script with the command's exit code.

The start of the change is one of two options:

* `--base` - a branch or a commit that the change left. The command reads what the current branch changes since then. Use it for a pull request.
* `--since` - the last commit before the change. The command reads all changes after it. Use it for a push. When the clone does not have the commit, or the commit is only zeros, the command selects every package.

The command prints one of three answers on stdout, and the reason on stderr:

* `-r` - every package. A changed file that is in no package, such as the lockfile, can affect each one. The command also prints `-r` when the folder of a changed package has a character that a shell or a filter reads in its own way, such as a space or a brace.
* `--filter` arguments - the changed packages and their dependents. They leave out the top folder of the workspace. Each path starts at the folder that the command runs in, so give the arguments to `pnpm` or `vp run` in the same folder.
* `none` - no package, since `--ignore` matches each changed file.

`--ignore` takes the patterns of a `.gitignore` file at the top of the git repository, with a comma between two patterns. The last pattern that matches a file decides, and a pattern that starts with `!` takes a file back. For example, `'*.md,!**/fixtures/**'` ignores Markdown, but not in a folder of test fixtures. A pattern can't take back a file when a different one ignores a folder that holds it, as in git. So `'docs/,!docs/fixtures/'` ignores all of `docs`. To take back a part of a folder, ignore what is in the folder: `'docs/*,!docs/fixtures/'`. With no `--ignore`, the command ignores no file.

With `--json`, the command prints the selection, its reason, the folders of the changed packages from the top of the workspace, and the arguments as JSON. For each option and exit code, run `pnpm exec affected-packages --help`.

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

To run the live checks, run this command. One runs `affected-packages` with the real git, in a temporary repository. The other runs the slop check with the repository's `.aislop/config.yml` on samples that break the TypeScript idioms. It shows that the config turns on each aislop rule that holds one. CI runs no live check.

```
vp run live:check
```

To build the package, run this command:

```
vp run build
```

The build writes the JavaScript and the types of each export into `dist`, which the npm package holds.

To find unused files, exports and dependencies, run this command:

```
vp run knip
```

To make the reference in the package, run `vp run docs:reference`. It writes the reference from the TSDoc of each export into `docs/reference/api`.

## License

Apache-2.0.
