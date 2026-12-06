import { writeBatch } from "../../db/write-batch";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { ensureMigrated } from "../../db/migrate";
import { invites, teachers } from "../../db/schema";
import { schoolCanSignIn } from "./access-state";
import { hashSchoolAccountPassword } from "./password";
import { sha256Hex } from "./tokens";

// Previously issued staff invites remain valid until their original expiry.
export async function acceptInvite(params: {
  token: string;
  name: string;
  password: string;
}): Promise<{ teacherId?: number; passwordHash?: string; error?: string; status?: number }> {
  await ensureMigrated();
  const db = getDb();

  const name = params.name.trim();
  if (name.length < 2) return { error: "Enter your full name.", status: 400 };
  if (params.password.length < 15) {
    return { error: "Password must be at least 15 characters.", status: 400 };
  }

  const tokenHash = await sha256Hex(params.token);
  const [invite] = await db
    .select()
    .from(invites)
    .where(and(eq(invites.tokenHash, tokenHash), isNull(invites.acceptedAt)))
    .limit(1);
  if (!invite) {
    return { error: "This invite link is invalid or already used.", status: 400 };
  }
  if (invite.expiresAt < Date.now()) {
    return { error: "This invite link has expired.", status: 400 };
  }

  if (!await schoolCanSignIn(invite.schoolId)) return { error: "School access is paused.", status: 403 };
  const passwordHash = await hashSchoolAccountPassword(params.password);
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const [insert] = await writeBatch([
    sql`INSERT INTO teachers (school_id, name, email, password_hash, role, status, email_verified_at)
      SELECT school_id, ${name}, email, ${passwordHash}, role, 'active', ${timestamp} FROM invites
      WHERE id = ${invite.id} AND token_hash = ${tokenHash} AND accepted_at IS NULL AND expires_at > ${now}
      AND NOT EXISTS (SELECT 1 FROM school_access WHERE school_id = invites.school_id AND
        (status <> 'active' OR starts_at > ${now} OR ends_at <= ${now}))
      ON CONFLICT(email) DO NOTHING`,
    sql`UPDATE invites SET accepted_at = ${timestamp} WHERE id = ${invite.id} AND changes() = 1`,
  ]);
  if (!insert.meta.changes) return { error: "This invitation was revoked, expired, or already used.", status: 409 };
  const [teacher] = await db.select({ id: teachers.id }).from(teachers).where(eq(teachers.email, invite.email));
  return { teacherId: teacher.id, passwordHash };
}
