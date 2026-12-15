import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

/**
 * Local development serves the SPA over HTTPS on https://localhost:5173 because
 * the session cookie is `Secure`. `/api/v1` is proxied to the loopback Hono
 * listener so the browser only ever talks to one origin
 * (ARCHITECTURE.md §5.2).
 */
export default defineConfig(() => {
  // HTTPS is the default because the session cookie is `Secure`. Set
  // DEV_HTTPS=false only for local visual checks where the dev certificate is
  // not yet trusted — `localhost` still counts as a secure context, so the
  // Secure cookie keeps working.
  const useHttps = process.env.DEV_HTTPS !== 'false';

  return {
    plugins: useHttps ? [react(), basicSsl()] : [react()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: true,
      port: 5173,
      strictPort: true,
      ...(useHttps ? { https: {} } : {}),
      proxy: {
        '/api/v1': {
          target: `http://127.0.0.1:${process.env.PORT ?? '3000'}`,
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
