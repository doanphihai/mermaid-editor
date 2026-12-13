import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and no clearing of the console.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Ignore the Rust build output: cargo rewrites target/debug/*.dll while
      // Vite's watcher is live, which otherwise throws EBUSY and kills dev.
      ignored: ["**/src-tauri/target/**"],
    },
  },
  build: {
    target: "es2021",
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});