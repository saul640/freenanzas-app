import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Independent entry: publishing MCP access never replaces the existing app bundle.
export default defineConfig({
  plugins: [react()],
  base: '/mcp-ui/',
  publicDir: false,
  build: { outDir: 'dist-mcp', emptyOutDir: true, rollupOptions: {
    input: 'mcp.html',
    output: { manualChunks(id) {
      if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return 'react';
      if (/node_modules\/(re2js|@firebase\/webchannel-wrapper)\//.test(id)) return 'firestore-transport';
    }},
  } },
});
