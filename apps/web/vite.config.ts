import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import mkcert from 'vite-plugin-mkcert';

/**
 * Local development serves the SPA over HTTPS on https://localhost:5173 because
 * the session cookie is `Secure` (ARCHITECTURE.md §5.2).
 *
 * `vite-plugin-mkcert` issues a certificate signed by a local CA that the
 * browser trusts, so `https://localhost:5173` loads without a warning. The CA is
 * installed once into the user's certificate stores; nothing here affects the
 * production deployment, where Caddy terminates real Let's Encrypt traffic.
 *
 * Set DEV_HTTPS=false only when a trusted certificate cannot be installed. The
 * app still works because `localhost` is a secure context, so the Secure cookie
 * is accepted over plain HTTP.
 */
export default defineConfig(() => {
  const useHttps = process.env.DEV_HTTPS !== 'false';

  return {
    plugins: useHttps ? [react(), mkcert()] : [react()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: true,
      port: 5173,
      strictPort: true,
      proxy: {
        '/api/v1': {
          target: `http://127.0.0.1:${process.env.PORT ?? '3000'}`,
          // Keep the original Host header so the server's same-origin guard sees
          // one consistent origin (apps/server/src/middleware/same-origin.ts).
          changeOrigin: false,
          secure: false,
        },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: true,
    },
  };
});
