import { createCipheriv, createDecipheriv, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const storedPassword = /^[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, cost, (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashOwnerPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}:${(await derive(password, salt)).toString("base64url")}`;
}

export async function verifyOwnerPassword(password: string, stored: string) {
  if (!storedPassword.test(stored)) return false;
  const [salt, key] = stored.split(":").map(value => Buffer.from(value, "base64url"));
  return timingSafeEqual(await derive(password, salt), key);
}

export function generateAuthenticatorSecret() {
  return Array.from(randomBytes(32), byte => alphabet[byte & 31]).join("");
}

function decodeSecret(secret: string) {
  const output = [];
  let bits = 0;
  let value = 0;
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits -= 8)) & 255);
    }
  }
  return Buffer.from(output);
}

export function authenticatorCode(secret: string, counter: number) {
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeSecret(secret)).update(time).digest();
  const offset = digest[digest.length - 1] & 15;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, "0");
}

export function matchingAuthenticatorStep(secret: string, code: string, now: number) {
  if (!/^\d{6}$/.test(code)) return undefined;
  const step = Math.floor(now / 30_000);
  return [step, step - 1, step + 1].find(counter =>
    counter >= 0 && timingSafeEqual(Buffer.from(authenticatorCode(secret, counter)), Buffer.from(code)),
  );
}

export function enrollmentAuthenticator(token: string, key: Buffer) {
  const seed = createHmac("sha256", key).update("cybershiksha:owner-enrollment:" + token).digest();
  return Array.from(seed, byte => alphabet[byte & 31]).join("");
}

export function sealOwnerAuthenticator(secret: string, key: Buffer, accountId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(accountId));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [iv, encrypted, cipher.getAuthTag()].map(bytes => bytes.toString("base64url")).join(".");
}

export function openOwnerAuthenticator(value: string, key: Buffer, accountId: string) {
  try {
    const [iv, encrypted, tag] = value.split(".").map(part => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(accountId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
