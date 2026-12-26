import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Independent entry: publishing MCP access never replaces the existing app bundle.
export default defineConfig({
  plugins: [react()],
  base: '/mcp-ui/',
  publicDir: false,
  build: { outDir: 'dist-mcp', emptyOutDir: true, rollupOptions: { input: 'mcp.html' } },
});
