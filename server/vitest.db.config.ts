import { defineConfig } from "vitest/config";

// Database tests: run against a separate database "legalrag_test" on the LOCAL
// Postgres (localhost:5442), recreated from scratch before every run.
// They use the fake embedder, so no model is downloaded.
// Run: npm run test:db   (needs docker compose up -d and a .env with DATABASE_URL)
export default defineConfig({
  test: {
    include: ["src/**/*.db.test.ts"],
    globalSetup: ["src/test/dbGlobalSetup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
