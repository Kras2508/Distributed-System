import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The HTTP admin of each node (:5001..5005) has no CORS headers, so the browser reaches it through this proxy:
 * /admin/3/status → http://<host>:5003/status. /sim goes to the demo simulation control API (:5099).
 * Socket.IO (:3001..3005) is reached directly (the gateway allows any origin).
 * Override the cluster host with WOLFNET_HOST (default localhost).
 */
const host = process.env.WOLFNET_HOST ?? 'localhost';
const proxy: Record<string, ProxyOptions> = {
  '/sim': { target: `http://${host}:${process.env.SIM_PORT ?? 5099}`, rewrite: (p) => p.replace(/^\/sim/, '') },
};
for (const id of [1, 2, 3, 4, 5]) {
  proxy[`/admin/${id}`] = { target: `http://${host}:${5000 + id}`, rewrite: (p) => p.replace(new RegExp(`^/admin/${id}`), '') };
}

export default defineConfig({
  plugins: [react()],
  // ../scripts/event-dedup.ts is shared with the CLI client, so the dev server may read the parent folder.
  server: { port: 5173, host: true, proxy, fs: { allow: ['..'] } },
  preview: { port: 5173, host: true, proxy },
});
