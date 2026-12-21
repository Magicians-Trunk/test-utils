/**
 * The disk in memory of a test file, under the made-up folder `/memory-disk` (see `MemoryDisk`).
 * Each test file has a disk of its own. A test file answers `node:fs` and `node:fs/promises` from
 * it, so this module imports nothing that reads the disk:
 *
 *   vi.mock('node:fs/promises', async (original) =>
 *     (await import('@magicians/test-utils/host-disk')).memory.promises(await original()));
 *
 * @module host-disk
 */
import { join, sep } from 'node:path';
import { MemoryDisk } from '../memory-disk/memory-disk.ts';

/** The disk, whose folder is the made-up one. */
export const memory = new MemoryDisk(join(sep, 'memory-disk'));
