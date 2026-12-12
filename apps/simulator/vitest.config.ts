import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'simulator',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    env: { TRAV_OFFLINE: '1' },
    // The replay and demo-path tests run the whole real runtime; under a full
    // parallel run they can pass the default 5 s. They take ~1 s alone.
    testTimeout: 20_000,
  },
});
