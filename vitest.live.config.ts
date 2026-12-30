import { createLiveConfig } from '@magicians/config/vitest/live-checks';

/**
 * The package's live checks, each a `*.live.ts` file in `live`. No test run reads them, and CI runs
 * none. `vp run live:check` runs them, with the real git and the real slop check of this computer,
 * in temporary folders.
 */
export default createLiveConfig({ test: { name: 'test-utils', include: ['live/*.live.ts'] } });
