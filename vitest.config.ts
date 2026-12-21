import { createVitestConfig } from '@magicians/config/vitest';

export default createVitestConfig({
  test: {
    coverage: {
      exclude: [
        // The bin of the command and its calls of the real git, which a live check runs.
        'src/affected-packages/bin.ts',
        'src/affected-packages/git.ts',
      ],
    },
  },
});
