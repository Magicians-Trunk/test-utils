import { join, sep } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { memory } from './host-disk.ts';

describe('the disk in memory of a test file, in place of the host disk', () => {
  it('is under the made-up folder', () => {
    expect(memory.root).toBe(join(sep, 'memory-disk'));
  });
});
