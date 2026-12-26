import { cp, mkdir } from 'node:fs/promises';
await mkdir('dist/mcp-ui', { recursive: true });
await cp('dist-mcp', 'dist/mcp-ui', { recursive: true });
