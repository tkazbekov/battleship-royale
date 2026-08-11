import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Separate from vite.config.ts so the tests don't pull in the react-compiler
// babel pass or the dev-server proxy — neither is relevant here, and both are
// extra ways for the test run to break for reasons unrelated to the code.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test-setup.ts'],
  },
});
