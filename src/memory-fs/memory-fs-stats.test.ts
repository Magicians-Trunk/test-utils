import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { memoryFs } from './memory-fs.ts';

const MADE = new Date('2026-01-01T00:00:00.000Z');
const WRITTEN = new Date('2026-01-01T00:00:01.000Z');
const CHANGED = new Date('2026-01-01T00:00:02.000Z');
const NS_IN_MS = 1_000_000n;

/** A disk whose file `/f` was made, written and changed at the three times. */
function changedDisk() {
  const disk = memoryFs();
  disk.write('/f', 'one');
  vi.setSystemTime(WRITTEN);
  disk.syncCalls.writeFileSync('/f', 'two', { flag: 'r+' });
  vi.setSystemTime(CHANGED);
  disk.chmod('/f', 0o600);
  return disk;
}

/** A time whose count of nanoseconds, as a number, rounds to under its millisecond. */
const ROUNDS_DOWN = 1_797_829_981_242;

describe('stat of memoryFs', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: MADE });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the times of a file as numbers and as dates', async () => {
    const stats = await changedDisk().calls.stat('/f');
    expect(stats).toMatchObject({
      atimeMs: MADE.getTime(),
      mtimeMs: WRITTEN.getTime(),
      ctimeMs: CHANGED.getTime(),
      atime: MADE,
      mtime: WRITTEN,
      ctime: CHANGED,
      birthtime: MADE,
      birthtimeMs: MADE.getTime(),
    });
  });

  it('gives the times as bigints when asked, with the dates', async () => {
    const [made, written, changed] = [MADE, WRITTEN, CHANGED].map((each) => BigInt(each.getTime()));
    expect(await changedDisk().calls.lstat('/f', { bigint: true })).toMatchObject({
      atimeMs: made,
      atimeNs: made! * NS_IN_MS,
      mtimeMs: written,
      mtimeNs: written! * NS_IN_MS,
      ctimeMs: changed,
      ctimeNs: changed! * NS_IN_MS,
      birthtimeMs: made,
      birthtimeNs: made! * NS_IN_MS,
      atime: MADE,
      mtime: WRITTEN,
      ctime: CHANGED,
      birthtime: MADE,
    });
  });

  it('gives each change in one millisecond a later time', () => {
    const disk = changedDisk();
    const times = [0o644, 0o600, 0o644].map((mode) => {
      disk.chmod('/f', mode);
      return disk.syncCalls.statSync('/f').ctimeMs;
    });
    expect(new Set(times).size).toBe(3);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    expect(disk.syncCalls.statSync('/f').ctime).toEqual(CHANGED);
  });

  it('gives a link the size in bytes of where it leads', async () => {
    const disk = memoryFs();
    disk.link('café', '/l');
    expect((await disk.calls.lstat('/l')).size).toBe(5);
  });

  it('gives the date of a change in its own millisecond', () => {
    vi.setSystemTime(ROUNDS_DOWN);
    const disk = memoryFs();
    const stats = disk.syncCalls.statSync('/');
    expect([stats.ctimeMs, stats.ctime.getTime()]).toEqual([ROUNDS_DOWN, ROUNDS_DOWN]);
  });

  it('gives each change a later time, however many come in one millisecond', () => {
    const disk = memoryFs();
    disk.write('/f', '');
    const changedMs = () => {
      disk.chmod('/f', 0o600);
      return disk.syncCalls.statSync('/f').ctimeMs;
    };
    let last = changedMs();
    let later = 0;
    for (let change = 0; change < 2500; change += 1) {
      const next = changedMs();
      later += next > last ? 1 : 0;
      last = next;
    }
    expect(later).toBe(2500);
    vi.setSystemTime(MADE.getTime() + 1);
    expect(changedMs()).toBeGreaterThan(last);
  });

  it('follows a clock that is set back', () => {
    const disk = changedDisk();
    vi.setSystemTime(MADE);
    disk.chmod('/f', 0o644);
    expect(disk.syncCalls.statSync('/f').ctimeMs).toBe(MADE.getTime());
  });
});
