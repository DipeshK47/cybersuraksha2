import { writeBatch } from "../../../../db/write-batch";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../../../db";
import { ensureMigrated } from "../../../../db/migrate";
import { individualCustomers, students } from "../../../../db/schema";
import { licenseOpen } from "../../../lib/access-state";
import { hashPassword, verifyPassword } from "../../../lib/password";
import { enforceKeyedRateLimit, enforceRateLimit } from "../../../lib/rate-limit";
import { destroySession } from "../../../lib/session";
import { createStudentSession } from "../../../lib/student-session";
import { randomToken, sha256Hex } from "../../../lib/tokens";
import { parseJson, rejectCrossSiteJson } from "../../../lib/validation";

const payload = z.discriminatedUnion("action", [
  z.object({ action: z.literal("login"), email: z.email().max(254).transform(value => value.toLowerCase()), password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("activate"), token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/), password: z.string().min(12).max(128) }),
]);

export async function POST(request: Request) {
  const crossSite = rejectCrossSiteJson(request);
  if (crossSite) return crossSite;
  const limit = enforceRateLimit(request, "auth:customer", 12, 60_000);
  if (limit) return limit;
  const parsed = await parseJson(request, payload);
  if (parsed.error) return parsed.error;
  await ensureMigrated();
  const data = parsed.data;
  const db = getDb();
  if (data.action === "login") {
    const limited = enforceKeyedRateLimit(`auth:customer-account:${data.email}`, 8, 5 * 60_000);
    if (limited) return limited;
    const [row] = await db.select({ customer: individualCustomers, student: students }).from(individualCustomers)
      .innerJoin(students, and(eq(individualCustomers.studentId, students.id), sql`${students.schoolId} IS NULL`))
      .where(eq(individualCustomers.email, data.email));
    if (!row || !await verifyPassword(data.password, row.student.passwordHash)) return Response.json({ error: "Email or password is incorrect." }, { status: 401 });
    if (!licenseOpen(row.customer) || row.student.status !== "active") return Response.json({ error: "Your learning access is paused. Contact CyberShiksha support." }, { status: 403 });
    const headers = new Headers();
    const cookie = await createStudentSession(request, row.student.id, row.student.passwordHash);
    if (!cookie) return Response.json({ error: "Sign in again to continue." }, { status: 409 });
    headers.append("Set-Cookie", cookie);
    headers.append("Set-Cookie", await destroySession(request));
    return Response.json({ ok: true }, { headers });
  }
  const activationHash = await sha256Hex(data.token);
  const [customer] = await db.select().from(individualCustomers).where(eq(individualCustomers.activationHash, activationHash));
  const invalid = () => Response.json({ error: "This activation link has expired or is no longer valid." }, { status: 400 });
  if (!customer || !customer.activationExpiresAt || customer.activationExpiresAt <= Date.now() || !["draft", "active"].includes(customer.status)) return invalid();
  const passwordHash = await hashPassword(data.password);
  const now = Date.now();
  const activationCode = randomToken();
  const valid = sql`activation_hash = ${activationHash} AND activation_expires_at > ${now} AND status IN ('draft', 'active')`;
  if (customer.studentId !== null) {
    const batch = await writeBatch([
      sql`UPDATE students SET password_hash = ${passwordHash} WHERE school_id IS NULL AND id = (
        SELECT student_id FROM individual_customers WHERE ${valid}
      )`,
      sql`UPDATE individual_customers SET activation_hash = NULL, activation_expires_at = NULL
        WHERE ${valid} AND changes() = 1`,
      sql`DELETE FROM student_sessions WHERE student_id = ${customer.studentId} AND changes() = 1`,
    ]);
    if (!batch[1].meta.changes) return invalid();
  } else {
    const batch = await writeBatch([
      sql`INSERT INTO students (class_name, roll_no, name, password_hash)
        SELECT '', ${activationCode}, name, ${passwordHash} FROM individual_customers WHERE student_id IS NULL AND ${valid}`,
      sql`UPDATE individual_customers SET student_id = (
        SELECT id FROM students WHERE school_id IS NULL AND roll_no = ${activationCode}
      ), activation_hash = NULL, activation_expires_at = NULL WHERE ${valid} AND changes() = 1`,
    ]);
    if (!batch[1].meta.changes) return invalid();
  }
  return Response.json({ ok: true });
}
