import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],

  server: {
    port: 5173,
    fallback: 'index.html',

    proxy: {
      '/api': {
        target: process.env.SSGA_API_TARGET || 'http://localhost:8081',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})