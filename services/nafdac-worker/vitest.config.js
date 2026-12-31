import { defineConfig } from 'vitest/config'

// The browser tests hold one Chromium at a time.
export default defineConfig({ test: { environment: 'node', include: ['test/**/*.test.js'], testTimeout: 30000 } })
