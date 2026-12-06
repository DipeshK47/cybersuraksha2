import { env } from "cloudflare:workers";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { ensureMigrated } from "../../db/migrate";
import { ownerAccounts, ownerAuthLimits, ownerAuthSessions } from "../../db/schema";
import { writeBatch } from "../../db/write-batch";
import { ownerStorageKey } from "./owner-accounts";
import { enrollmentAuthenticator, hashOwnerPassword, matchingAuthenticatorStep, openOwnerAuthenticator, sealOwnerAuthenticator, verifyOwnerPassword } from "./owner-crypto";
import { randomToken, sha256Hex } from "./tokens";

const settings = env as unknown as Record<string, string | undefined>;
const authCookies = { challenge: "cybershiksha_owner_challenge", session: "cybershiksha_owner_session" };
const timeout = { challenge: 5 * 60_000, session: 2 * 3_600_000 };
type Kind = keyof typeof authCookies;

function credentials() {
  const email = settings.CYBERSHIKSHA_OWNER_EMAIL?.trim().toLowerCase();
  const hash = settings.CYBERSHIKSHA_OWNER_PASSWORD_HASH;
  const secret = settings.CYBERSHIKSHA_OWNER_AUTHENTICATOR_SECRET;
  if (settings.CYBERSHIKSHA_OWNER_ENABLED !== "1" || !email || !hash || !secret || !/^[A-Z2-7]{32}$/.test(secret)) return null;
  return { email, hash, secret };
}

function credentialKey(account: NonNullable<ReturnType<typeof credentials>>) {
  return sha256Hex(JSON.stringify([account.email, account.hash, account.secret]));
}

export function ownerRequestAllowed(request: Request) {
  const url = new URL(request.url);
  return url.protocol === "https:" || (
    process.env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

function readToken(headers: Headers, kind: Kind) {
  const name = authCookies[kind] + "=";
  const value = headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(name))?.slice(name.length);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function authCookie(request: Request, kind: Kind, token = "") {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${authCookies[kind]}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? timeout[kind] / 1000 : 0}${secure}`;
}

const activeAccount = and(isNull(ownerAccounts.revokedAt), sql`${ownerAccounts.passwordHash} IS NOT NULL AND ${ownerAccounts.authenticator} IS NOT NULL`);

export async function ownerIdentity(headers: Headers) {
  const primary = credentials();
  const token = readToken(headers, "session");
  if (!primary || !token) return null;
  await ensureMigrated();
  const db = getDb();
  const [session] = await db.select({ credentialsId: ownerAuthSessions.credentialsId }).from(ownerAuthSessions).where(and(
    eq(ownerAuthSessions.tokenHash, await sha256Hex(token)),
    eq(ownerAuthSessions.kind, "session"),
    gt(ownerAuthSessions.expiresAt, Date.now()),
  ));
  if (!session) return null;
  if (session.credentialsId === await credentialKey(primary)) {
    return { email: primary.email, primaryEmail: primary.email, accountId: null, canManageOwners: true };
  }
  if (!ownerStorageKey()) return null;
  const [account] = await db.select({ email: ownerAccounts.email, canManageOwners: ownerAccounts.canManageOwners }).from(ownerAccounts)
    .where(and(eq(ownerAccounts.id, session.credentialsId), activeAccount));
  return account && account.email !== primary.email
    ? { ...account, primaryEmail: primary.email, accountId: session.credentialsId }
    : null;
}

async function attempt(bucket: string, limit: number, now: number) {
  const [row] = await getDb().insert(ownerAuthLimits)
    .values({ bucket, attempts: 1, resetAt: now + 10 * 60_000 })
    .onConflictDoUpdate({
      target: ownerAuthLimits.bucket,
      set: {
        attempts: sql`CASE WHEN reset_at <= ${now} THEN 1 ELSE MIN(attempts + 1, ${limit + 1}) END`,
        resetAt: sql`CASE WHEN reset_at <= ${now} THEN ${now + 10 * 60_000} ELSE reset_at END`,
      },
    }).returning({ attempts: ownerAuthLimits.attempts });
  return row.attempts <= limit;
}

export async function startOwnerSignIn(request: Request, email: string, password: string) {
  const primary = credentials();
  if (!primary) return Response.json({ error: "Owner sign-in hasn’t been configured." }, { status: 503 });
  await ensureMigrated();
  const now = Date.now();
  const ip = request.headers.get("cf-connecting-ip") ?? "loopback";
  if (!await attempt(`password:${await sha256Hex(ip)}`, 8, now) || !await attempt("password:owner", 30, now)) {
    return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }
  const db = getDb();
  const isPrimary = email === primary.email;
  const [account] = !isPrimary && ownerStorageKey() ? await db.select({
    id: ownerAccounts.id, passwordHash: ownerAccounts.passwordHash,
  }).from(ownerAccounts).where(and(eq(ownerAccounts.email, email), activeAccount)) : [];
  const valid = await verifyOwnerPassword(password, account?.passwordHash ?? primary.hash);
  if (!valid || (!isPrimary && !account)) {
    return Response.json({ error: "Email or password is incorrect." }, { status: 401 });
  }
  const key = account?.id ?? await credentialKey(primary);
  const token = randomToken();
  const previous = readToken(request.headers, "challenge");
  await db.batch([
    db.delete(ownerAuthSessions).where(sql`expires_at <= ${now} OR token_hash = ${previous ? await sha256Hex(previous) : ""}`),
    db.delete(ownerAuthLimits).where(sql`reset_at <= ${now}`),
    db.insert(ownerAuthSessions).values({ tokenHash: await sha256Hex(token), credentialsId: key, kind: "challenge", expiresAt: now + timeout.challenge }),
  ]);
  return Response.json({ ok: true }, { headers: { "Set-Cookie": authCookie(request, "challenge", token) } });
}

function ownerSignedIn(request: Request, token: string) {
  const headers = new Headers();
  headers.append("Set-Cookie", authCookie(request, "session", token));
  headers.append("Set-Cookie", authCookie(request, "challenge"));
  return Response.json({ ok: true }, { headers });
}

export async function finishOwnerSignIn(request: Request, code: string) {
  const primary = credentials();
  const challenge = readToken(request.headers, "challenge");
  const expired = () => Response.json({ error: "Sign in again to request a new verification step." }, { status: 401 });
  if (!primary || !challenge) return expired();
  await ensureMigrated();
  const now = Date.now();
  const challengeHash = await sha256Hex(challenge);
  const db = getDb();
  const [pending] = await db.select({ credentialsId: ownerAuthSessions.credentialsId }).from(ownerAuthSessions).where(and(
    eq(ownerAuthSessions.tokenHash, challengeHash), eq(ownerAuthSessions.kind, "challenge"), gt(ownerAuthSessions.expiresAt, now),
  ));
  if (!pending) return expired();
  if (!await attempt(`verify:${challengeHash}`, 5, now) || !await attempt("verify:owner", 15, now)) {
    await db.delete(ownerAuthSessions).where(eq(ownerAuthSessions.tokenHash, challengeHash));
    return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }

  const key = pending.credentialsId;
  const isPrimary = key === await credentialKey(primary);
  let secret = isPrimary ? primary.secret : null;
  if (!isPrimary) {
    const storageKey = ownerStorageKey();
    const [account] = await db.select({ email: ownerAccounts.email, authenticator: ownerAccounts.authenticator }).from(ownerAccounts)
      .where(and(eq(ownerAccounts.id, key), activeAccount));
    if (!storageKey || !account?.authenticator || account.email === primary.email) return expired();
    secret = openOwnerAuthenticator(account.authenticator, storageKey, key);
  }
  if (!secret) return expired();

  const counter = matchingAuthenticatorStep(secret, code, now);
  const invalidCode = () => Response.json({ error: "Enter a new code from your authenticator app." }, { status: 422 });
  if (counter === undefined) return invalidCode();
  const token = randomToken();
  const previous = readToken(request.headers, "session");
  const [claimed] = await writeBatch([
    sql`INSERT INTO owner_authenticator_use (credentials_id, counter)
      SELECT ${key}, ${counter} WHERE EXISTS (SELECT 1 FROM owner_auth_sessions
        WHERE token_hash = ${challengeHash} AND credentials_id = ${key} AND kind = 'challenge' AND expires_at > ${now})
      AND (${isPrimary ? 1 : 0} OR EXISTS (SELECT 1 FROM owner_accounts
        WHERE id = ${key} AND revoked_at IS NULL AND password_hash IS NOT NULL AND authenticator IS NOT NULL))
      ON CONFLICT(credentials_id) DO UPDATE SET counter = excluded.counter WHERE counter < excluded.counter`,
    sql`INSERT INTO owner_auth_sessions (token_hash, credentials_id, kind, expires_at)
      SELECT ${await sha256Hex(token)}, ${key}, 'session', ${now + timeout.session} WHERE changes() = 1`,
    sql`DELETE FROM owner_auth_sessions WHERE changes() = 1 AND token_hash IN (${challengeHash}, ${previous ? await sha256Hex(previous) : ""})`,
  ]);
  if (!claimed.meta.changes) return invalidCode();
  return ownerSignedIn(request, token);
}

export async function enrollOwner(request: Request, token: string, setup?: { password: string; code: string }) {
  const primary = credentials();
  const key = ownerStorageKey();
  if (!primary || !key) return Response.json({ error: "Owner setup is unavailable." }, { status: 503 });
  const now = Date.now();
  const ip = request.headers.get("cf-connecting-ip") ?? "loopback";
  await ensureMigrated();
  if (!await attempt(`enroll-ip:${await sha256Hex(ip)}`, 20, now)) {
    return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }

  const inviteHash = await sha256Hex(token);
  const [invite] = await getDb().select({ id: ownerAccounts.id, email: ownerAccounts.email }).from(ownerAccounts).where(and(
    eq(ownerAccounts.inviteHash, inviteHash), gt(ownerAccounts.inviteExpiresAt, now),
    isNull(ownerAccounts.passwordHash), isNull(ownerAccounts.revokedAt),
  ));
  const invalidInvite = () => Response.json({ error: "This setup link has expired or already been used." }, { status: 400 });
  if (!invite || invite.email === primary.email) return invalidInvite();

  const secret = enrollmentAuthenticator(token, key);
  if (!setup) return Response.json({ email: invite.email, secret });
  if (!await attempt(`enroll:${inviteHash}`, 8, now)) {
    return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }
  const counter = matchingAuthenticatorStep(secret, setup.code, now);
  if (counter === undefined) return Response.json({ error: "Enter a new code from your authenticator app." }, { status: 422 });

  const hash = await hashOwnerPassword(setup.password);
  const authenticator = sealOwnerAuthenticator(secret, key, invite.id);
  const verifiedAt = Date.now();
  const session = randomToken();
  const previous = readToken(request.headers, "session");
  const [claimed] = await writeBatch([
    sql`UPDATE owner_accounts SET password_hash = ${hash}, authenticator = ${authenticator}, invite_hash = NULL, invite_expires_at = NULL
      WHERE id = ${invite.id} AND invite_hash = ${inviteHash} AND invite_expires_at > ${verifiedAt}
      AND password_hash IS NULL AND revoked_at IS NULL`,
    sql`INSERT INTO owner_authenticator_use (credentials_id, counter) SELECT ${invite.id}, ${counter} WHERE changes() = 1
      ON CONFLICT(credentials_id) DO UPDATE SET counter = excluded.counter`,
    sql`INSERT INTO owner_auth_sessions (token_hash, credentials_id, kind, expires_at)
      SELECT ${await sha256Hex(session)}, ${invite.id}, 'session', ${verifiedAt + timeout.session} WHERE changes() = 1`,
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${invite.email}, 'owner.activate', ${invite.email}, '{}', ${verifiedAt} WHERE changes() = 1`,
    sql`DELETE FROM owner_auth_sessions WHERE changes() = 1 AND token_hash = ${previous ? await sha256Hex(previous) : ""}`,
  ]);
  if (!claimed.meta.changes) return invalidInvite();
  return ownerSignedIn(request, session);
}

export async function signOutOwner(request: Request) {
  const token = readToken(request.headers, "session");
  const challenge = readToken(request.headers, "challenge");
  if (token || challenge) {
    await ensureMigrated();
    await getDb().delete(ownerAuthSessions).where(sql`token_hash IN
      (${token ? await sha256Hex(token) : ""}, ${challenge ? await sha256Hex(challenge) : ""})`);
  }
  const headers = new Headers();
  headers.append("Set-Cookie", authCookie(request, "session"));
  headers.append("Set-Cookie", authCookie(request, "challenge"));
  return Response.json({ ok: true }, { headers });
}
