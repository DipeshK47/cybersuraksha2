import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { individualCustomers, schoolAccess } from "../../db/schema";

export function licenseOpen(
  license: { status: string; startsAt: number | null; endsAt: number | null },
  now = Date.now(),
) {
  return license.status === "active"
    && (license.startsAt === null || license.startsAt <= now)
    && (license.endsAt === null || now < license.endsAt);
}

export async function schoolCanSignIn(schoolId: number) {
  const [row] = await getDb().select().from(schoolAccess).where(eq(schoolAccess.schoolId, schoolId));
  return !row || licenseOpen(row);
}

export async function standaloneCanSignIn(studentId: number) {
  const [row] = await getDb().select().from(individualCustomers).where(eq(individualCustomers.studentId, studentId));
  return Boolean(row && licenseOpen(row));
}

export async function delegatedSchoolManagement(schoolId: number) {
  const [grant] = await getDb().select({ delegated: schoolAccess.delegated }).from(schoolAccess)
    .where(eq(schoolAccess.schoolId, schoolId));
  return grant?.delegated ?? true;
}

export function capacityError(error: unknown): Response | null {
  const detail = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : String(error);
  if (detail.includes("owner_section_capacity")) return Response.json({ error: "This school has reached its classroom section limit." }, { status: 409 });
  if (detail.includes("owner_student_capacity")) return Response.json({ error: "This school has reached its student seat limit." }, { status: 409 });
  if (detail.includes("owner_teacher_capacity")) return Response.json({ error: "This school has reached its staff seat limit." }, { status: 409 });
  return null;
}
