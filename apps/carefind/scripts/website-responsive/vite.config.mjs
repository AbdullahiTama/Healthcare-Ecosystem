// Builds the responsive-audit harness with CareFind's own resolution of the shared website package.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '../..')
export default defineConfig({
  root: here,
  plugins: [react()],
  logLevel: 'warn',
  resolve: {
    alias: {
      'lucide-react': path.resolve(app, 'node_modules/lucide-react'),
      react: path.resolve(app, 'node_modules/react'),
      'react-dom': path.resolve(app, 'node_modules/react-dom'),
      '@care-ecosystem/shared-website': path.resolve(app, '../../packages/shared-website/src'),
    },
  },
  build: { outDir: path.resolve(here, 'dist'), emptyOutDir: true },
})
