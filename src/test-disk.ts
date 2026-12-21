/**
 * The disk in memory of a test file, and the git repositories it makes on it (see
 * `memory-repos.ts`). Each test file has a disk of its own. A test file answers `node:fs/promises`
 * from it, so this module imports nothing that reads the disk:
 *
 *   vi.mock('node:fs/promises', async () => (await import('@magicians/test-utils/test-disk')).memory.calls);
 */
import { memoryFs } from './memory-fs.ts';
import { memoryRepos } from './memory-repos.ts';

export { TEST_AUTHOR } from './memory-repos.ts';

/** The disk every repository of a test file is on. */
export const memory = memoryFs();

const repos = memoryRepos(memory);

/** {@inheritDoc memory-repos!MemoryRepos.fs} */
export const fs = repos.fs;

/** {@inheritDoc memory-repos!MemoryRepos.write} */
export const write = repos.write;

/** {@inheritDoc memory-repos!MemoryRepos.commitFiles} */
export const commitFiles = repos.commitFiles;

/** {@inheritDoc memory-repos!MemoryRepos.memoryRepo} */
export const memoryRepo = repos.memoryRepo;

/** {@inheritDoc memory-repos!MemoryRepos.linkedWorktree} */
export const linkedWorktree = repos.linkedWorktree;

/** {@inheritDoc memory-repos!MemoryRepos.outsideRepo} */
export const outsideRepo = repos.outsideRepo;

/** {@inheritDoc memory-repos!MemoryRepos.packRepo} */
export const packRepo = repos.packRepo;
