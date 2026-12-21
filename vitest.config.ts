import { createVitestConfig } from '@magicians/config/vitest';

export default createVitestConfig({
  test: {
    coverage: {
      exclude: [
        // CI runs it, and it reads the real repository's git history.
        'src/ci-affected-main.ts',
        // CI runs them. One reads GitHub, and one reads CI's workflow and the packages.
        'src/ci-tested-main.ts',
        'src/ci-test-steps-main.ts',
      ],
    },
  },
});
