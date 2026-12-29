import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('http://127.0.0.1:54321'),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('test-anon-key'),
  },
  resolve: {
    // Imported by packages/shared-documents, which has no node_modules: resolved from this app's.
    dedupe: ['pdfmake'],
    alias: {
      'lucide-react': path.resolve(__dirname, 'node_modules/lucide-react'),
      '@supabase/supabase-js': path.resolve(__dirname, 'node_modules/@supabase/supabase-js'),
      'resend': path.resolve(__dirname, 'node_modules/resend'),
      '@care-ecosystem/design-system/components': path.resolve(__dirname, '../../packages/design-system/src/components'),
      '@care-ecosystem/design-system': path.resolve(__dirname, '../../packages/design-system/src/theme.js'),
      '@care-ecosystem/shared-documents': path.resolve(__dirname, '../../packages/shared-documents/src'),
      '@care-ecosystem/shared-website': path.resolve(__dirname, '../../packages/shared-website/src'),
      '@care-ecosystem/shared-pharmacovigilance': path.resolve(__dirname, '../../packages/shared-pharmacovigilance/src'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}', 'api/**/*.test.{js,jsx}'],
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{js,jsx}', 'api/**/*.{js,jsx}'],
      exclude: ['**/*.test.{js,jsx}', '**/node_modules/**', '**/dist/**'],
    },
    // Above the 5000ms `asyncUtilTimeout` configured in src/test/setup.js (see
    // the reasoning there): when a findBy* runs out of time it must fail with
    // RTL's own message, which names the element it could not find, rather
    // than vitest's generic "test timed out" — which only holds while the test
    // timeout stays clear of the async-util one. A hung test still fails in 15s.
    testTimeout: 15000,
    // The PGlite suites boot an in-process Postgres and replay migrations in beforeAll. Under a loaded machine (CI, or the full
    // suite running in parallel) that exceeds the 10 s default and the whole FILE fails to start, which reads as a flaky test.
    // A hook that really hangs still fails, after two minutes. Test assertions and the per-test timeout are unchanged.
    hookTimeout: 120000,
  },
})
