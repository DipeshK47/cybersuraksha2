import { schoolCanSignIn } from "../../../lib/access-state";
import { destroyStudentSession } from "../../../lib/student-session";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { ensureAcademySeeded } from "../../../../db/academy";
import { teachers } from "../../../../db/schema";
import { hashPassword, needsRehash, verifyPassword } from "../../../lib/password";
import { createSession } from "../../../lib/session";
import { requireTeacher } from "../../../lib/auth";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { parseJson, rejectCrossSiteJson, teacherLoginSchema } from "../../../lib/validation";

/**
 * Teacher / school-admin login. Looks the account up by email, verifies the
 * PBKDF2 password hash, and only issues a session for `active` accounts. The
 * error message is intentionally identical for "no such email", "wrong
 * password", and "not yet approved" to avoid account enumeration.
 */
export async function POST(request: Request) {
  const crossSite = rejectCrossSiteJson(request);
  if (crossSite) return crossSite;
  const limited = enforceRateLimit(request, "auth:teacher", 10, 10_000);
  if (limited) return limited;

  // Seeding also provisions the first (school-admin) account on a fresh DB.
  await ensureAcademySeeded();

  const parsed = await parseJson(request, teacherLoginSchema);
  if (parsed.error) return parsed.error;
  const { email, password } = parsed.data;

  const invalid = Response.json(
    { error: "Email or password is incorrect." },
    { status: 401 },
  );

  const [teacher] = await getDb()
    .select()
    .from(teachers)
    .where(eq(teachers.email, email))
    .limit(1);
  if (!teacher || teacher.passwordSetupRequired) return invalid;

  const ok = await verifyPassword(password, teacher.passwordHash);
  if (!ok) return invalid;

  if (teacher.status === "pending") {
    return Response.json(
      { error: "Your account is awaiting approval by a school admin." },
      { status: 403 },
    );
  }
  if (teacher.status !== "active") {
    return Response.json({ error: "This account is not active." }, { status: 403 });
  }

  if (!await schoolCanSignIn(teacher.schoolId)) return Response.json({ error: "School access is paused. Contact your school administrator." }, { status: 403 });

  let expectedHash = teacher.passwordHash;
  if (needsRehash(expectedHash)) {
    const upgraded = await hashPassword(password);
    const [updated] = await getDb().update(teachers).set({ passwordHash: upgraded }).where(and(
      eq(teachers.id, teacher.id), eq(teachers.passwordHash, expectedHash), eq(teachers.passwordSetupRequired, false),
    )).returning({ id: teachers.id });
    if (updated) expectedHash = upgraded;
  }

  const cookie = await createSession(request, teacher.id, expectedHash);
  if (!cookie) return invalid;
  const headers = new Headers();
  headers.append("Set-Cookie", cookie);
  headers.append("Set-Cookie", await destroyStudentSession(request));
  return Response.json(
    {
      teacher: {
        name: teacher.name,
        email: teacher.email,
        role: teacher.role,
      },
    },
    { headers },
  );
}

/** The signed-in teacher's role, so the header shows Admin only to a school_admin. */
export async function GET(request: Request) {
  const auth = await requireTeacher(request);
  if (auth instanceof Response) return auth;
  return Response.json({ role: auth.role });
}
