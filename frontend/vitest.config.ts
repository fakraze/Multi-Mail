import { defineConfig, mergeConfig } from 'vitest/config'

import viteConfig from './vite.config.ts'

// Component tests only. The pure helper tests (tests/*.test.mjs) run with `node --test`.
export default mergeConfig(viteConfig, defineConfig({
  envDir: false,
  test: {
    environment: 'jsdom',
    include: ['tests/component/**/*.test.tsx'],
    setupFiles: ['tests/component/setup.ts'],
    // Never the address of a running local backend, which would change real Gmail.
    env: { VITE_BACKEND_URL: 'http://mail-backend.invalid' },
  },
}))
