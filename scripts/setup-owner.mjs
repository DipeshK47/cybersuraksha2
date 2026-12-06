import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { generateAuthenticatorSecret, hashOwnerPassword } from "../app/lib/owner-crypto.ts";

if (!process.stdin.isTTY) {
  console.error("Open an interactive terminal to set up the owner account.");
  process.exit(1);
}

const productionValues = process.argv.includes("--deployment");
const path = resolve(productionValues ? ".env.owner-deployment.local" : ".env.local");
let existing = "";
try {
  existing = await readFile(path, "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const config = /^(?:export\s+)?CYBERSHIKSHA_OWNER_(?:ENABLED|EMAIL|PASSWORD_HASH|AUTHENTICATOR_SECRET)=.*(?:\r?\n|$)/gm;
if (config.test(existing) && !process.argv.includes("--rotate")) {
  console.error("An owner configuration already exists. Add --rotate to replace it and invalidate its sessions.");
  process.exit(1);
}

let masked = false;
const output = new Writable({
  write(chunk, encoding, callback) {
    if (!masked) process.stdout.write(chunk, encoding);
    callback();
  },
});
const terminal = createInterface({ input: process.stdin, output, terminal: true });
terminal.on("SIGINT", () => { terminal.close(); process.exit(130); });

async function hidden(prompt) {
  process.stdout.write(prompt);
  masked = true;
  try { return await terminal.question(""); }
  finally { masked = false; process.stdout.write("\n"); }
}

try {
  const email = (await terminal.question("Owner email: ")).trim().toLowerCase();
  if (!/^[^\s@"']+@[^\s@"']+\.[^\s@"']+$/.test(email) || email.length > 254) throw new Error("Enter a valid owner email.");
  const password = await hidden("Password (at least 16 characters): ");
  if (password.length < 16 || password.length > 128) throw new Error("Use a password between 16 and 128 characters.");
  if (password !== await hidden("Confirm password: ")) throw new Error("Passwords do not match.");
  const hash = await hashOwnerPassword(password);
  const secret = generateAuthenticatorSecret();
  const variables = [
    "CYBERSHIKSHA_OWNER_ENABLED=1",
    `CYBERSHIKSHA_OWNER_EMAIL="${email.replace(/[\\$]/g, "\\$&")}"`,
    `CYBERSHIKSHA_OWNER_PASSWORD_HASH=${hash}`,
    `CYBERSHIKSHA_OWNER_AUTHENTICATOR_SECRET=${secret}`,
  ];
  if (!/^(?:export\s+)?CYBERSHIKSHA_OWNER_STORAGE_SECRET=/m.test(existing)) {
    variables.push(`CYBERSHIKSHA_OWNER_STORAGE_SECRET=${randomBytes(32).toString("hex")}`);
  }
  const directory = await mkdtemp(join(dirname(path), ".owner-setup-"));
  try {
    const temporary = join(directory, "credentials");
    await writeFile(temporary, existing.replace(config, "").trimEnd() + "\n\n" + variables.join("\n") + "\n", { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  console.log(`\nOwner configuration saved to ${path}.\n`);
  console.log("Add a time-based account in your authenticator app.");
  console.log(`Account: CyberShiksha · ${email}\nSetup key: ${secret}\n`);
  if (!productionValues) console.log("Restart the local server to load the owner configuration.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  terminal.close();
}
