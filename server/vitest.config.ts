import { defineConfig } from "vitest/config";

// Unit tests: no .env, no database, no model download.
// Database tests (*.db.test.ts) run separately with: npm run test:db
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.db.test.ts", "node_modules/**"],
  },
});
