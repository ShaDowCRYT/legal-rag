import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";

// Load the repo-root .env file if it exists (Node's built-in loader, no dotenv).
const rootEnvFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env");
if (fs.existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

let env;
try {
  env = loadEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid configuration");
  process.exit(1);
}

createApp().listen(env.PORT, () => {
  console.warn(`legal-rag API listening on port ${env.PORT}`);
});
