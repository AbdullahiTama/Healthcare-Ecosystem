import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

const hasSentry = !!process.env.SENTRY_AUTH_TOKEN

export default defineConfig({
  plugins: [
    react(),
  ],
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
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    target: 'es2015',
  },
})
