import { env, waitUntil } from "cloudflare:workers";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { ensureMigrated } from "../../db/migrate";
import { schoolAccountActivations, schoolAccess, schools, students, teachers } from "../../db/schema";
import { writeBatch } from "../../db/write-batch";
import { hashSchoolAccountPassword } from "./password";
import { randomToken, sha256Hex } from "./tokens";

const settings = env as unknown as Record<string, string | undefined> & { SCHOOL_ACCOUNT_EMAIL?: SendEmail };
const ttl = 48 * 3_600_000;
const attemptLimit = 6;
const leaseTime = 5 * 60_000;
const resendInterval = 30_000;

type Role = "teacher" | "school_admin";
type Purpose = "activate" | "reset";
type StudentInput = { name: string; rollNo: string; email: string };

export class AccountActivationError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

function signingKey() {
  const secret = settings.CYBERSHIKSHA_ACTIVATION_SECRET;
  return secret && /^[a-f0-9]{64}$/i.test(secret) ? Buffer.from(secret, "hex") : null;
}

function signActivation(key: Buffer, id: string) {
  return createHmac("sha256", key).update("cybershiksha:school-account:" + id).digest();
}

export const schoolActivationToken = /^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/;

type SendActivationEmail = (message: { from: string; to: string; text: string; subject: string }) => Promise<unknown>;

function deliveryConfig(send?: SendActivationEmail) {
  const email = settings.CYBERSHIKSHA_ACTIVATION_FROM;
  const origin = settings.CYBERSHIKSHA_ACTIVATION_ORIGIN;
  const key = signingKey();
  const mailer = settings.SCHOOL_ACCOUNT_EMAIL;
  if (!key || !email || !origin || (!send && !mailer)) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin.replace(/\/$/, "")) return null;
    return {
      email, origin: url.origin,
      token: (id: string) => `${id}.${signActivation(key, id).toString("base64url")}`,
      send: send ?? ((message: Parameters<SendActivationEmail>[0]) => mailer!.send(message)),
    };
  } catch { return null; }
}

function activationId(token: string) {
  if (!schoolActivationToken.test(token)) return null;
  const key = signingKey();
  if (!key) return null;
  const [id, signature] = token.split(".");
  const supplied = Buffer.from(signature, "base64url");
  return signature === supplied.toString("base64url") && timingSafeEqual(signActivation(key, id), supplied) ? id : null;
}

async function claimPassword() {
  // This high-entropy generated password is discarded. Only activation can install a usable hash.
  return "disabled$" + await sha256Hex(randomToken());
}

function kickDelivery() {
  const config = deliveryConfig();
  if (config) waitUntil(deliverSchoolAccountEmails().catch(() => {
    console.error("School account mail delivery could not run.");
  }));
}

export async function createSchoolTeacher({ schoolId, name, email, role }: { schoolId: number; name: string; email: string; role: Role }) {
  const now = Date.now();
  const activation = crypto.randomUUID();
  const passwordHash = await claimPassword();
  const db = getDb();
  const results = await writeBatch([
    db.insert(teachers).values({ schoolId, name, email, role, status: "pending", passwordHash, passwordSetupRequired: true })
      .onConflictDoNothing({ target: teachers.email }).returning({ id: teachers.id }),
    sql`INSERT INTO school_account_activations (id, school_id, teacher_id, recipient_email, purpose, created_at, expires_at, next_attempt_at)
      SELECT ${activation}, school_id, id, email, 'activate', ${now}, ${now + ttl}, ${now}
      FROM teachers WHERE school_id = ${schoolId} AND email = ${email} AND password_hash = ${passwordHash}`,
  ]);
  if (!results[0].results.length) throw new AccountActivationError("A staff account already uses this email. Use Send password email for an existing school account.", 409);
  kickDelivery();
  return { id: Number(results[0].results[0].id), email, role, activation: "queued" as const };
}

export async function createSchoolStudents(
  schoolId: number,
  classroom: { id: number; name: string },
  roster: StudentInput[],
) {
  if (new Set(roster.map(row => row.rollNo)).size !== roster.length) {
    throw new AccountActivationError("Each roll number must appear only once in the import.", 400);
  }
  const now = Date.now();
  const db = getDb();
  const candidates = await Promise.all(roster.map(async row => ({ ...row, passwordHash: await claimPassword(), activation: crypto.randomUUID() })));
  const writes = candidates.flatMap(row => [
    db.insert(students).values({
      schoolId, classId: classroom.id, className: classroom.name, rollNo: row.rollNo, name: row.name,
      contactEmail: row.email, passwordSetupRequired: true, passwordHash: row.passwordHash,
    }).onConflictDoNothing().returning({ id: students.id, name: students.name, rollNo: students.rollNo, className: students.className }),
    sql`INSERT INTO school_account_activations (id, school_id, student_id, recipient_email, purpose, created_at, expires_at, next_attempt_at)
      SELECT ${row.activation}, school_id, id, contact_email, 'activate', ${now}, ${now + ttl}, ${now}
      FROM students WHERE school_id = ${schoolId} AND class_id = ${classroom.id} AND roll_no = ${row.rollNo} AND password_hash = ${row.passwordHash}`,
  ]);
  const result = await writeBatch(writes);
  const created = result.filter((_, index) => index % 2 === 0).flatMap(result => result.results);
  if (created.length) kickDelivery();
  return {
    students: created.map(row => ({ id: Number(row.id), name: String(row.name), rollNo: String(row.roll_no),
      className: String(row.class_name), activation: "queued" as const })),
    skipped: roster.length - created.length,
  };
}

type Account = { teacherId: number; studentId?: never } | { teacherId?: never; studentId: number };

export async function isSchoolAccountDeliveryLocked(schoolId: number) {
  const [school] = await getDb().select({ status: schoolAccess.status }).from(schoolAccess)
    .where(eq(schoolAccess.schoolId, schoolId));
  return school?.status === "suspended" || school?.status === "archived";
}

export async function reissueSchoolAccountEmail(schoolId: number, account: Account, firstStudentEmail?: string) {
  const now = Date.now();
  const id = crypto.randomUUID();
  const db = getDb();
  const staff = account.teacherId !== undefined;
  if (await isSchoolAccountDeliveryLocked(schoolId)) throw new AccountActivationError("Restore the school before sending password email.", 409);
  const teacher = staff ? (await db.select().from(teachers).where(and(eq(teachers.id, account.teacherId), eq(teachers.schoolId, schoolId))))[0] : null;
  const learner = !staff ? (await db.select().from(students).where(and(eq(students.id, account.studentId!), eq(students.schoolId, schoolId))))[0] : null;
  const record = teacher ?? learner;
  if (!record) throw new AccountActivationError("Account not found.", 404);
  if (record.status === "suspended") throw new AccountActivationError("Restore the account before sending password email.", 409);
  const email = (teacher?.email ?? learner?.contactEmail ?? firstStudentEmail)?.trim().toLowerCase();
  if (!email) throw new AccountActivationError("Add a student or guardian email before sending a password link.", 400);
  const targetId = record.id;
  const target = staff ? sql`teacher_id = ${targetId}` : sql`student_id = ${targetId}`;
  const purpose: Purpose = record.passwordHash.startsWith("disabled$") ? "activate" : "reset";
  const available = sql`NOT EXISTS (SELECT 1 FROM school_access WHERE school_id = ${schoolId} AND status IN ('suspended', 'archived'))`;
  const canResend = sql`NOT EXISTS (SELECT 1 FROM school_account_activations WHERE school_id = ${schoolId}
    AND ${target} AND used_at IS NULL AND revoked_at IS NULL AND created_at > ${now - resendInterval})`;
  const updated = await writeBatch([
    staff
      ? sql`UPDATE teachers SET password_setup_required = 1 WHERE id = ${targetId} AND school_id = ${schoolId}
          AND status <> 'suspended' AND email = ${email} AND ${available} AND ${canResend}`
      : sql`UPDATE students SET password_setup_required = 1, contact_email = COALESCE(contact_email, ${email})
          WHERE id = ${targetId} AND school_id = ${schoolId} AND status = 'active'
          AND (contact_email IS NULL OR contact_email = ${email}) AND ${available} AND ${canResend}`,
    sql`INSERT INTO school_account_activations (id, school_id, teacher_id, student_id, recipient_email, purpose, created_at, expires_at, next_attempt_at)
      SELECT ${id}, ${schoolId}, ${account.teacherId ?? null}, ${account.studentId ?? null}, ${email}, ${purpose}, ${now}, ${now + ttl}, ${now}
      WHERE changes() = 1`,
    sql`UPDATE school_account_activations SET revoked_at = ${now}
      WHERE school_id = ${schoolId} AND ${target} AND id <> ${id} AND used_at IS NULL AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM school_account_activations WHERE id = ${id})`,
    staff
      ? sql`DELETE FROM sessions WHERE teacher_id = ${targetId} AND EXISTS (SELECT 1 FROM school_account_activations WHERE id = ${id})`
      : sql`DELETE FROM student_sessions WHERE student_id = ${targetId} AND EXISTS (SELECT 1 FROM school_account_activations WHERE id = ${id})`,
  ]);
  if (!updated[0].meta.changes) {
    const recent = await db.get(sql`SELECT 1 FROM school_account_activations WHERE school_id = ${schoolId}
      AND ${target} AND used_at IS NULL AND revoked_at IS NULL AND created_at > ${now - resendInterval} LIMIT 1`);
    if (recent) throw new AccountActivationError("A password link was just issued. Wait 30 seconds before resending.", 429);
    throw new AccountActivationError("Account changed. Refresh before trying again.", 409);
  }
  kickDelivery();
  return { activation: "queued" as const };
}

function currentActivation(id: string, now: number) {
  return sql`SELECT 1 FROM school_account_activations AS activation
      WHERE activation.id = ${id} AND activation.used_at IS NULL AND activation.revoked_at IS NULL AND activation.expires_at > ${now}
      AND NOT EXISTS (SELECT 1 FROM school_access WHERE school_id = activation.school_id AND status IN ('suspended', 'archived'))`;
}

export async function activateSchoolAccount(token: string, password: string) {
  const id = activationId(token);
  if (!id) return null;
  await ensureMigrated();
  const db = getDb();
  const [row] = await db.select().from(schoolAccountActivations)
    .where(and(eq(schoolAccountActivations.id, id), isNull(schoolAccountActivations.usedAt), isNull(schoolAccountActivations.revokedAt)));
  if (!row || row.expiresAt <= Date.now()) return null;
  const hash = await hashSchoolAccountPassword(password);
  const now = Date.now();
  const staff = row.teacherId !== null;
  const [updated] = await writeBatch([
    staff
      ? sql`UPDATE teachers SET password_hash = ${hash}, password_setup_required = 0, status = 'active', email_verified_at = ${new Date(now).toISOString()}
        WHERE id = ${row.teacherId} AND school_id = ${row.schoolId} AND email = ${row.recipientEmail} AND status <> 'suspended'
        AND password_setup_required = 1 AND EXISTS (${currentActivation(id, now)})`
      : sql`UPDATE students SET password_hash = ${hash}, password_setup_required = 0
        WHERE id = ${row.studentId} AND school_id = ${row.schoolId} AND contact_email = ${row.recipientEmail} AND status = 'active'
        AND password_setup_required = 1 AND EXISTS (${currentActivation(id, now)})`,
    sql`UPDATE school_account_activations SET used_at = ${now} WHERE id = ${id} AND changes() = 1`,
  ]);
  return updated.meta.changes ? (staff ? "teacher" : "student") : null;
}

type Delivery = NonNullable<ReturnType<typeof deliveryConfig>>;
export async function deliverSchoolAccountEmails(send?: SendActivationEmail) {
  const config = deliveryConfig(send);
  if (!config) return;
  await ensureMigrated();
  const db = getDb();
  const now = Date.now();
  const due = and(
    isNull(schoolAccountActivations.sentAt), isNull(schoolAccountActivations.usedAt), isNull(schoolAccountActivations.revokedAt),
    lte(schoolAccountActivations.nextAttemptAt, now),
    sql`${schoolAccountActivations.attempts} < ${attemptLimit} AND ${schoolAccountActivations.expiresAt} > ${now}`,
    sql`NOT EXISTS (SELECT 1 FROM school_access WHERE school_id = ${schoolAccountActivations.schoolId} AND status IN ('suspended', 'archived'))`,
  );
  const pending = await db.select({
    delivery: schoolAccountActivations,
    schoolName: schools.name,
    staffName: teachers.name,
    studentName: students.name,
    className: students.className,
    rollNo: students.rollNo,
  }).from(schoolAccountActivations)
    .innerJoin(schools, eq(schools.id, schoolAccountActivations.schoolId))
    .leftJoin(teachers, and(eq(teachers.id, schoolAccountActivations.teacherId), eq(teachers.schoolId, schoolAccountActivations.schoolId),
      eq(teachers.email, schoolAccountActivations.recipientEmail), ne(teachers.status, "suspended"), eq(teachers.passwordSetupRequired, true)))
    .leftJoin(students, and(eq(students.id, schoolAccountActivations.studentId), eq(students.schoolId, schoolAccountActivations.schoolId),
      eq(students.contactEmail, schoolAccountActivations.recipientEmail), eq(students.status, "active"), eq(students.passwordSetupRequired, true)))
    .where(and(due, or(isNotNull(teachers.id), isNotNull(students.id)))).orderBy(schoolAccountActivations.nextAttemptAt).limit(24);
  for (const account of pending) {
    const { delivery, schoolName, staffName, studentName, className, rollNo } = account;
    const lease = crypto.randomUUID();
    const [claimed] = await db.update(schoolAccountActivations).set({
      lease, nextAttemptAt: now + leaseTime, attempts: sql`${schoolAccountActivations.attempts} + 1`,
    }).where(and(eq(schoolAccountActivations.id, delivery.id), due)).returning();
    if (!claimed) continue;
    const owned = and(eq(schoolAccountActivations.id, claimed.id), eq(schoolAccountActivations.lease, lease));
    try {
      await sendActivation(config, claimed, { schoolName, staffName, studentName, className, rollNo });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const lastErrorCode = typeof code === "string" && /^E_[A-Z0-9_]{1,60}$/.test(code) ? code : "DELIVERY_ERROR";
      console.error("School account email rejected", { code: lastErrorCode, attempt: claimed.attempts });
      await db.update(schoolAccountActivations).set({
        lastErrorCode, nextAttemptAt: Date.now() + 60_000 * 2 ** (claimed.attempts - 1), lease: null,
      }).where(owned);
      continue;
    }
    await db.update(schoolAccountActivations).set({ sentAt: Date.now(), lastErrorCode: null, lease: null }).where(owned);
  }
}

function sendActivation(config: Delivery, row: typeof schoolAccountActivations.$inferSelect, account: {
  schoolName: string; staffName: string | null; studentName: string | null; className: string | null; rollNo: string | null;
}) {
  const url = `${config.origin}/activate-account#token=${config.token(row.id)}`;
  const wording = row.purpose === "reset" ? "Reset your" : "Set your";
  const details = account.studentName
    ? `${account.studentName} · ${account.schoolName}\nClass: ${account.className} · Roll number: ${account.rollNo}`
    : `${account.staffName} · ${account.schoolName}`;
  return config.send({
    from: config.email,
    to: row.recipientEmail,
    subject: `${wording} CyberShiksha password`,
    text: `${wording} CyberShiksha password using this one-time link:\n\n${details}\n\n${url}\n\nThe link expires 48 hours after it was requested. If you weren’t expecting this email, contact your school.\n`,
  });
}

export async function schoolActivationStates(schoolId: number) {
  const rows = await getDb().select({
    teacherId: schoolAccountActivations.teacherId, studentId: schoolAccountActivations.studentId,
    attempts: schoolAccountActivations.attempts, sentAt: schoolAccountActivations.sentAt,
    expiresAt: schoolAccountActivations.expiresAt, lastErrorCode: schoolAccountActivations.lastErrorCode,
  }).from(schoolAccountActivations).where(and(
    eq(schoolAccountActivations.schoolId, schoolId),
    isNull(schoolAccountActivations.usedAt), isNull(schoolAccountActivations.revokedAt),
  )).orderBy(schoolAccountActivations.createdAt);
  const staff = new Map<number, string>(), learners = new Map<number, string>();
  const now = Date.now();
  const configured = Boolean(deliveryConfig());
  for (const row of rows) {
    let state = "Queued";
    if (row.expiresAt <= now) state = "Expired";
    else if (row.sentAt) state = "Sent";
    else if (row.lastErrorCode === "E_RECIPIENT_PLAN_RESTRICTED") state = "Blocked by email plan";
    else if (row.lastErrorCode === "E_RECIPIENT_SUPPRESSED") state = "Address suppressed";
    else if (row.attempts >= attemptLimit) state = "Delivery failed";
    else if (!configured && !row.attempts) state = "Email service unavailable";
    else if (row.lastErrorCode) state = "Retry scheduled";
    if (row.teacherId) staff.set(row.teacherId, state);
    if (row.studentId) learners.set(row.studentId, state);
  }
  return { staff, learners };
}
