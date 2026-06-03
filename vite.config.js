import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  build: { outDir: '../frontend/public/driver-app' },
  base: '/driver-app/',
})
