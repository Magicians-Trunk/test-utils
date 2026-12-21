import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { commitFiles, fs, memory, memoryRepo } from './test-disk.ts';

describe('the disk in memory of a test file', () => {
  it('makes repositories on its disk, which isomorphic-git reads through fs', async () => {
    const repo = await memoryRepo();
    await commitFiles(repo, { 'more.ts': 'more\n' });
    expect(memory.text(join(repo, 'more.ts'))).toBe('more\n');
    expect(fs.promises).toBe(memory.calls);
  });
});
