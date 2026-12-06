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

type OwnerManager = { email: string; primaryEmail: string; accountId: string | null };

function managerStillAllowed({ accountId }: OwnerManager) {
  return sql`(${accountId} IS NULL OR EXISTS (
    SELECT 1 FROM owner_accounts WHERE id = ${accountId} AND can_manage_owners = 1
      AND revoked_at IS NULL AND password_hash IS NOT NULL AND authenticator IS NOT NULL
  ))`;
}

export async function ownerAccessList(manager: OwnerManager) {
  const accounts = await getDb().select({
    email: ownerAccounts.email, inviteExpiresAt: ownerAccounts.inviteExpiresAt,
    active: sql<boolean>`${ownerAccounts.passwordHash} IS NOT NULL AND ${ownerAccounts.authenticator} IS NOT NULL`.mapWith(Boolean),
    revokedAt: ownerAccounts.revokedAt, canManageOwners: ownerAccounts.canManageOwners,
  }).from(ownerAccounts).orderBy(asc(ownerAccounts.email));
  return {
    primaryEmail: manager.primaryEmail, signedInEmail: manager.email,
    accounts: accounts.filter(account => account.email !== manager.primaryEmail),
  };
}

export async function inviteOwner(manager: OwnerManager, email: string, origin: string, canManageOwners?: boolean) {
  if (manager.primaryEmail === email) return Response.json({ error: "That email is the primary owner." }, { status: 409 });
  if (!ownerStorageKey()) return Response.json({ error: "Owner invitations are unavailable." }, { status: 503 });

  const now = Date.now();
  const token = randomToken();
  const expires = now + 24 * 3_600_000;
  const permission = canManageOwners === undefined ? null : Number(canManageOwners);
  const [issued] = await writeBatch([
    sql`INSERT INTO owner_accounts (id, email, invite_hash, invite_expires_at, created_at, can_manage_owners)
      SELECT ${crypto.randomUUID()}, ${email}, ${await sha256Hex(token)}, ${expires}, ${now}, COALESCE(${permission}, 0)
      WHERE ${managerStillAllowed(manager)}
      ON CONFLICT(email) DO UPDATE
      SET id = excluded.id, invite_hash = excluded.invite_hash, invite_expires_at = excluded.invite_expires_at, revoked_at = NULL,
        can_manage_owners = COALESCE(${permission}, owner_accounts.can_manage_owners)
      WHERE owner_accounts.password_hash IS NULL`,
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${manager.email}, 'owner.invite', email, json_object('canManageOwners', can_manage_owners), ${now}
      FROM owner_accounts WHERE email = ${email} AND changes() = 1`,
  ]);
  if (!issued.meta.changes) return Response.json({ error: "This account is active or your owner permissions changed." }, { status: 409 });
  return Response.json({ acceptUrl: `${origin}/owner/setup#token=${token}` });
}

export async function revokeOwner(manager: OwnerManager, email: string) {
  if (manager.primaryEmail === email) return Response.json({ error: "The primary owner cannot be revoked here." }, { status: 409 });
  if (manager.email === email) return Response.json({ error: "Ask another owner to remove your access." }, { status: 409 });
  const now = Date.now();
  const [revoked] = await writeBatch([
    sql`UPDATE owner_accounts SET revoked_at = ${now}, password_hash = NULL, authenticator = NULL,
      invite_hash = NULL, invite_expires_at = NULL WHERE email = ${email} AND revoked_at IS NULL AND ${managerStillAllowed(manager)}`,
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${manager.email}, 'owner.revoke', ${email}, '{}', ${now} WHERE changes() = 1`,
    sql`DELETE FROM owner_auth_sessions WHERE changes() = 1 AND credentials_id IN (SELECT id FROM owner_accounts WHERE email = ${email})`,
  ]);
  if (!revoked.meta.changes) return Response.json({ error: "Owner access is already revoked or unavailable." }, { status: 404 });
  return Response.json({ ok: true });
}
