import { env } from "cloudflare:workers";
import { asc, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { ownerAccounts } from "../../db/schema";
import { writeBatch } from "../../db/write-batch";
import { randomToken, sha256Hex } from "./tokens";

export function ownerStorageKey() {
  const key = (env as unknown as Record<string, string | undefined>).CYBERSHIKSHA_OWNER_STORAGE_SECRET;
  return key && /^[a-f0-9]{64}$/i.test(key) ? Buffer.from(key, "hex") : null;
}

export async function ownerAccessList(primaryEmail: string) {
  const accounts = await getDb().select({
    email: ownerAccounts.email, inviteExpiresAt: ownerAccounts.inviteExpiresAt,
    active: sql<boolean>`${ownerAccounts.passwordHash} IS NOT NULL AND ${ownerAccounts.authenticator} IS NOT NULL`.mapWith(Boolean),
    revokedAt: ownerAccounts.revokedAt,
  }).from(ownerAccounts).orderBy(asc(ownerAccounts.email));
  return { primaryEmail, accounts: accounts.filter(account => account.email !== primaryEmail) };
}

export async function inviteOwner(primaryEmail: string, email: string, origin: string) {
  if (primaryEmail === email) return Response.json({ error: "That email is the primary owner." }, { status: 409 });
  if (!ownerStorageKey()) return Response.json({ error: "Owner invitations are unavailable." }, { status: 503 });

  const now = Date.now();
  const token = randomToken();
  const expires = now + 24 * 3_600_000;
  const [issued] = await writeBatch([
    sql`INSERT INTO owner_accounts (id, email, invite_hash, invite_expires_at, created_at)
      VALUES (${crypto.randomUUID()}, ${email}, ${await sha256Hex(token)}, ${expires}, ${now})
      ON CONFLICT(email) DO UPDATE
      SET id = excluded.id, invite_hash = excluded.invite_hash, invite_expires_at = excluded.invite_expires_at, revoked_at = NULL
      WHERE owner_accounts.password_hash IS NULL`,
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${primaryEmail}, 'owner.invite', ${email}, '{}', ${now} WHERE changes() = 1`,
  ]);
  if (!issued.meta.changes) return Response.json({ error: "This owner already has an active account." }, { status: 409 });
  return Response.json({ acceptUrl: `${origin}/owner/setup#token=${token}` });
}

export async function revokeOwner(primaryEmail: string, email: string) {
  if (primaryEmail === email) return Response.json({ error: "The primary owner cannot be revoked here." }, { status: 409 });
  const now = Date.now();
  const [revoked] = await writeBatch([
    sql`UPDATE owner_accounts SET revoked_at = ${now}, password_hash = NULL, authenticator = NULL,
      invite_hash = NULL, invite_expires_at = NULL WHERE email = ${email} AND revoked_at IS NULL`,
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${primaryEmail}, 'owner.revoke', ${email}, '{}', ${now} WHERE changes() = 1`,
    sql`DELETE FROM owner_auth_sessions WHERE credentials_id IN (SELECT id FROM owner_accounts WHERE email = ${email})`,
  ]);
  if (!revoked.meta.changes) return Response.json({ error: "Owner access is already revoked or unavailable." }, { status: 404 });
  return Response.json({ ok: true });
}
