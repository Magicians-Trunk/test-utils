import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { memoryFs } from './memory-fs.ts';

const MADE = new Date('2026-01-01T00:00:00.000Z');
const WRITTEN = new Date('2026-01-01T00:00:01.000Z');
const CHANGED = new Date('2026-01-01T00:00:02.000Z');
const NS_IN_MS = 1_000_000n;

describe('stat of memoryFs', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: MADE });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A disk whose file `/f` was made, written and changed at the three times. */
  function changedDisk() {
    const disk = memoryFs();
    disk.write('/f', 'one');
    vi.setSystemTime(WRITTEN);
    disk.write('/f', 'two', { flag: 'r+' });
    vi.setSystemTime(CHANGED);
    disk.chmod('/f', 0o600);
    return disk;
  }

  it('gives the times of a file as numbers and as dates', async () => {
    const stats = await changedDisk().calls.stat('/f');
    expect(stats).toMatchObject({
      atimeMs: WRITTEN.getTime(),
      mtimeMs: WRITTEN.getTime(),
      ctimeMs: CHANGED.getTime(),
      atime: WRITTEN,
      mtime: WRITTEN,
      ctime: CHANGED,
      birthtime: MADE,
      birthtimeMs: MADE.getTime(),
    });
  });

  it('gives the times as bigints when asked, with the dates', async () => {
    const [made, written, changed] = [MADE, WRITTEN, CHANGED].map((each) => BigInt(each.getTime()));
    expect(await changedDisk().calls.lstat('/f', { bigint: true })).toMatchObject({
      atimeMs: written,
      atimeNs: written! * NS_IN_MS,
      mtimeMs: written,
      mtimeNs: written! * NS_IN_MS,
      ctimeMs: changed,
      ctimeNs: changed! * NS_IN_MS,
      birthtimeMs: made,
      birthtimeNs: made! * NS_IN_MS,
      atime: WRITTEN,
      mtime: WRITTEN,
      ctime: CHANGED,
      birthtime: MADE,
    });
  });

  it('gives each change in one millisecond a later time', () => {
    const disk = changedDisk();
    const times = [0o644, 0o600, 0o644].map((mode) => {
      disk.chmod('/f', mode);
      return disk.stats('/f').ctimeMs;
    });
    expect(new Set(times).size).toBe(3);
    expect(times).toEqual(times.toSorted((a, b) => Number(a) - Number(b)));
    expect(disk.stats('/f').ctime).toEqual(CHANGED);
  });

  it('gives a link the size in bytes of where it leads', async () => {
    const disk = memoryFs();
    disk.link('café', '/l');
    expect((await disk.calls.lstat('/l')).size).toBe(5);
  });
});
