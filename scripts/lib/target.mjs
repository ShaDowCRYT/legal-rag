// Which database a proof script may use. It never prints DATABASE_URL or the password.
//
//   - by default: ONLY the local database on localhost:5442;
//   - with --neon: ONLY a Neon host (*.neon.tech) with sslmode=require (or verify-full).
//
// So a script can never touch some other database by accident, and --neon with a
// local URL fails (you meant Neon but the Neon URL was not set in this terminal).
// A variable set in the terminal ($env:DATABASE_URL = "...") wins over the .env file.

export function databaseTarget(argv = process.argv) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see .env.example).");
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  const host = u.hostname.toLowerCase();
  const isLocal = ["localhost", "127.0.0.1"].includes(host) && u.port === "5442";
  const wantNeon = argv.includes("--neon");

  if (!wantNeon) {
    if (!isLocal) throw new Error("Without --neon this script only runs against the local database on localhost:5442.");
    return { kind: "local", url, label: "local database (localhost:5442)" };
  }
  if (!host.endsWith(".neon.tech")) {
    throw new Error("--neon was given, but DATABASE_URL is not a Neon host (*.neon.tech). Set $env:DATABASE_URL to the Neon URL in this terminal first.");
  }
  const sslmode = u.searchParams.get("sslmode");
  if (!["require", "verify-full"].includes(sslmode ?? "")) {
    throw new Error("--neon: DATABASE_URL must include sslmode=require.");
  }
  // The host name is not a secret (no user or password in it).
  return { kind: "neon", url, label: `Neon (host ${host})` };
}
