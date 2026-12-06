import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

function workspaceEntry(server) {
  server.middlewares.use((req, res, next) => {
    if (req.url?.split('?')[0] === '/workspace') req.url = '/dashboard/';
    next();
  });
}

export default defineConfig({
  base: "/dashboard/",
  plugins: [react(), { name: 'workspace-entry', configureServer: workspaceEntry, configurePreviewServer: workspaceEntry }],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        ws: true,
      },
      '/ws': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
})
