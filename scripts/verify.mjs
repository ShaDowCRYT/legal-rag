// Adapted from the Rota repo: C:\Users\HomePC\Documents\Dev and Design\rota\scripts\verify.mjs
// Changes for legal-rag: server/ + web/ instead of server/ + app/; legal-rag settings keys;
// DeepSeek key pattern instead of Flutterwave; the AsyncStorage rule scan is replaced by
// ports/Redis and data/raw rule scans; file scans also cover untracked files that git
// would commit (so the scans work before the first commit).
//
// Run from the repo root:  node scripts/verify.mjs

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = path.join(root, "server");
const webDir = path.join(root, "web");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const npxCommand = process.platform === "win32" ? "npx.cmd" : "npx";

const settingsKeys = [
  "DATABASE_URL",
  "POSTGRES_PASSWORD",
  "REDIS_URL",
  "PORT",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_BASE_URL",
  "ANSWER_MODEL",
  "PRICE_INPUT_PER_MTOK",
  "PRICE_CACHE_HIT_PER_MTOK",
  "PRICE_OUTPUT_PER_MTOK",
  "PRICE_INPUT_PER_MTOK_PEAK",
  "PRICE_INPUT_PER_MTOK_OFFPEAK",
  "PRICE_CACHE_HIT_PER_MTOK_PEAK",
  "PRICE_CACHE_HIT_PER_MTOK_OFFPEAK",
  "PRICE_OUTPUT_PER_MTOK_PEAK",
  "PRICE_OUTPUT_PER_MTOK_OFFPEAK",
  "PRICE_PEAK_HOURS_UTC",
  "EMBEDDING_MODEL",
  "MODEL_CACHE_DIR",
  "MODEL_ALLOW_DOWNLOAD",
  "CHUNK_SIZE_TOKENS",
  "CHUNK_OVERLAP_TOKENS",
  "INGESTION_MANIFEST",
  "INGESTION_WORKER",
  "SIMILARITY_THRESHOLD",
  "RETRIEVAL_MODE",
  "RATE_LIMIT_MAX",
  "RATE_LIMIT_WINDOW_SECONDS",
  "TRUST_PROXY_HOPS",
];

const sensitiveKeyPattern =
  /(SECRET|TOKEN|PASSWORD|PASS|DSN|CREDENTIAL|API_?KEY|PRIVATE_?KEY|DATABASE_URL|REDIS_URL)/i;

let checksRun = 0;
let stoppedAt = "";

function log(message = "") {
  process.stdout.write(`${message}\n`);
}

function redact(text) {
  let output = String(text ?? "");
  const keys = new Set([
    ...settingsKeys.filter((key) => sensitiveKeyPattern.test(key)),
    ...Object.keys(process.env).filter((key) => sensitiveKeyPattern.test(key)),
  ]);

  for (const key of keys) {
    const value = process.env[key];
    if (value) {
      output = output.split(value).join("[REDACTED]");
    }
  }

  return output;
}

function writeOutput(stream, text) {
  const cleaned = redact(text).replace(/\r?\n$/, "");
  if (cleaned.length > 0) {
    stream.write(`${cleaned}\n`);
  }
}

function mark(label, ok) {
  checksRun += 1;
  if (!ok) {
    stoppedAt = label;
  }
  log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  return ok;
}

function executeCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    encoding: "utf8",
    shell: process.platform === "win32",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (result.stdout) {
    writeOutput(process.stdout, result.stdout);
  }
  if (result.stderr) {
    writeOutput(process.stderr, result.stderr);
  }
  if (result.error) {
    process.stderr.write(`${redact(result.error.message)}\n`);
  }

  return !result.error && result.status === 0;
}

function runStep(label, command, args, options = {}) {
  log(`\n${label}`);
  log(`  $ ${command} ${args.join(" ")}`);
  return mark(label, executeCommand(command, args, options));
}

/** Files git tracks, plus untracked files that are not ignored (what a commit could include). */
function listRepoFiles() {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" },
  );

  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message ?? "git ls-files failed");
  }

  return [...new Set(result.stdout.split("\0").filter(Boolean))];
}

function readText(file) {
  const absolute = path.join(root, file);
  try {
    if (!fs.statSync(absolute).isFile()) return null;
    const content = fs.readFileSync(absolute, "utf8");
    return content.includes("\0") ? null : content;
  } catch {
    return null;
  }
}

function checkRepoEnvNames() {
  const label = "Secret scan: no .env or *.env.local in the repo";
  log("\nSecret scan: file names");

  let files;
  try {
    files = listRepoFiles();
  } catch (error) {
    process.stderr.write(`${redact(error.message)}\n`);
    return mark(label, false);
  }

  const bad = files.filter((file) => {
    const name = path.posix.basename(file.replace(/\\/g, "/"));
    return name === ".env" || name.endsWith(".env.local");
  });

  for (const file of bad) {
    log(`  Found: ${file}`);
  }

  log(`  Files scanned: ${files.length}`);
  return mark(label, bad.length === 0);
}

function checkRepoTextForSecrets() {
  const label = "Secret scan: no repo text with a credential string";
  log("\nSecret scan: text files");
  const urlWithPassword = new RegExp(
    "(?:postgres(?:ql)?|rediss?|mysql|mongodb(?:\\+srv)?)\\:\\/\\/[^:\\/@\\s]+:[^@\\/\\s]+@",
    "i",
  );
  // DeepSeek (and other OpenAI-style) API keys start with "sk-".
  const apiKey = new RegExp("\\bs" + "k-[A-Za-z0-9]{20,}");

  let files;
  try {
    files = listRepoFiles();
  } catch (error) {
    process.stderr.write(`${redact(error.message)}\n`);
    return mark(label, false);
  }

  const hits = [];
  let scanned = 0;
  for (const file of files) {
    const content = readText(file);
    if (content === null) continue;
    scanned += 1;
    content.split(/\r?\n/).forEach((line, index) => {
      if (urlWithPassword.test(line) || apiKey.test(line)) {
        hits.push(`${file}:${index + 1}`);
      }
    });
  }

  for (const hit of hits) {
    log(`  Found: ${hit}`);
  }

  log(`  Text files scanned: ${scanned}`);
  return mark(label, hits.length === 0);
}

function checkEnvIgnored() {
  const label = "Secret scan: .env files, data/raw and the model cache are ignored by git";
  log("\nSecret scan: git ignore rules");
  const candidates = [
    ".env",
    ".env.local",
    ".env.production",
    "server/.env",
    "web/.env",
    "data/raw/evidence-act-2011.pdf",
    ".model-cache/model.onnx",
    ".models/model.onnx",
  ];
  const notIgnored = [];

  for (const file of candidates) {
    const result = spawnSync(
      "git",
      ["check-ignore", "-q", "--no-index", "--", file],
      { cwd: root, encoding: "utf8" },
    );

    if (result.error || ![0, 1].includes(result.status)) {
      process.stderr.write(
        `${redact(result.error?.message ?? "git check-ignore failed")}\n`,
      );
      return mark(label, false);
    }

    if (result.status !== 0) {
      notIgnored.push(file);
    }
  }

  for (const file of notIgnored) {
    log(`  Not ignored: ${file}`);
  }

  return mark(label, notIgnored.length === 0);
}

function checkNoPdfs() {
  const label = "Rule scan: no PDF files in the repo";
  log("\nRule scan: PDFs");
  let files;
  try {
    files = listRepoFiles();
  } catch (error) {
    process.stderr.write(`${redact(error.message)}\n`);
    return mark(label, false);
  }
  const pdfs = files.filter((file) => file.toLowerCase().endsWith(".pdf"));
  for (const file of pdfs) {
    log(`  Found: ${file}`);
  }
  return mark(label, pdfs.length === 0);
}

function checkPortsAndRedis() {
  const label = "Rule scan: ports block (compose name, 5442, no container_name, no Redis)";
  log("\nRule scan: ports and Redis");
  const problems = [];

  const compose = readText("docker-compose.yml") ?? "";
  if (!/^name:\s*legalrag\s*$/m.test(compose)) problems.push('docker-compose.yml: missing "name: legalrag"');
  if (!compose.includes('"5442:5432"')) problems.push('docker-compose.yml: missing "5442:5432"');
  if (/container_name/.test(compose)) problems.push("docker-compose.yml: has container_name");
  if (!/legalrag_pgdata/.test(compose)) problems.push("docker-compose.yml: missing volume legalrag_pgdata");
  const composeCode = compose
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  if (/redis/i.test(composeCode)) problems.push("docker-compose.yml: has a Redis setting");

  const envExample = readText(".env.example") ?? "";
  if (!/^PORT=3300$/m.test(envExample)) problems.push(".env.example: PORT=3300 missing");
  if (/^REDIS_URL=/m.test(envExample)) problems.push(".env.example: has REDIS_URL");

  for (const pkg of ["server/package.json", "web/package.json"]) {
    const json = readText(pkg);
    if (json === null) {
      problems.push(`${pkg}: missing`);
      continue;
    }
    const deps = { ...JSON.parse(json).dependencies, ...JSON.parse(json).devDependencies };
    for (const name of Object.keys(deps)) {
      if (/redis|bullmq/i.test(name)) problems.push(`${pkg}: depends on ${name}`);
    }
  }

  for (const problem of problems) {
    log(`  ${problem}`);
  }
  return mark(label, problems.length === 0);
}

function isEnvFile(name) {
  return (
    name === ".env" ||
    (name.startsWith(".env.") && name !== ".env.example") ||
    name.endsWith(".env.local")
  );
}

function hideEnvFiles() {
  const hidden = [];
  const suffix = `.verify-hidden-${process.pid}`;

  for (const directory of [root, serverDir, webDir]) {
    if (!fs.existsSync(directory)) {
      continue;
    }

    const names = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter(isEnvFile);

    for (const name of names) {
      const original = path.join(directory, name);
      const backup = path.join(directory, `${name}${suffix}`);
      if (fs.existsSync(backup)) {
        throw new Error("A temporary hidden file name is already in use.");
      }
      fs.renameSync(original, backup);
      hidden.push({ original, backup });
    }
  }

  return hidden;
}

function restoreEnvFiles(hidden) {
  for (let index = hidden.length - 1; index >= 0; index -= 1) {
    fs.renameSync(hidden[index].backup, hidden[index].original);
  }
}

function runIsolatedServerTests() {
  const label = "Test isolation: server tests with no settings, no .env, no model cache";
  log(`\n${label}`);
  const env = { ...process.env };
  for (const key of settingsKeys) {
    delete env[key];
  }
  delete env.DOTENV_CONFIG_PATH;
  // Point the model cache at an empty folder that does not exist, so a test
  // that tried to load the real model would have nothing cached to use.
  env.MODEL_CACHE_DIR = path.join(root, ".verify-empty-model-cache");

  let hidden = [];
  let ok = false;

  try {
    hidden = hideEnvFiles();
    log(`  Hid ${hidden.length} local env file(s) for this check.`);
    log(`  $ ${npmCommand} test`);
    ok = executeCommand(npmCommand, ["test"], { cwd: serverDir, env });
  } catch (error) {
    process.stderr.write(`${redact(error.message)}\n`);
    ok = false;
  } finally {
    try {
      restoreEnvFiles(hidden);
    } catch (error) {
      process.stderr.write(`${redact(error.message)}\n`);
      ok = false;
    }
  }

  return mark(label, ok);
}

function finish(passed = false) {
  log("\n=== Summary ===");
  log(`Checks run: ${checksRun}`);
  log(`Result: ${passed ? "PASS" : "FAIL"}`);
  if (!passed) {
    log(`Stopped at: ${stoppedAt}`);
    process.exitCode = 1;
  }
}

function main() {
  log("legal-rag verification");

  const steps = [
    ["server: npm run build", npmCommand, ["run", "build"], serverDir],
    ["server: npx tsc --noEmit", npxCommand, ["tsc", "--noEmit"], serverDir],
    ["server: npm run lint", npmCommand, ["run", "lint"], serverDir],
    ["server: npm test", npmCommand, ["test"], serverDir],
    ["web: npm run typecheck", npmCommand, ["run", "typecheck"], webDir],
    ["web: npm run lint", npmCommand, ["run", "lint"], webDir],
    ["web: npm run build", npmCommand, ["run", "build"], webDir],
  ];

  for (const [label, command, args, cwd] of steps) {
    if (!runStep(label, command, args, { cwd })) {
      return finish();
    }
  }

  const checks = [
    checkRepoEnvNames,
    checkRepoTextForSecrets,
    checkEnvIgnored,
    checkNoPdfs,
    checkPortsAndRedis,
    runIsolatedServerTests,
  ];
  for (const check of checks) {
    if (!check()) {
      return finish();
    }
  }

  return finish(true);
}

main();
