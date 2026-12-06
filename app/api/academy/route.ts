import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import { students } from "../../../db/schema";
import { schoolActivationStates } from "../../lib/school-account-activation";
import { getScopedAcademyData } from "../../../db/academy";
import { requireTeacher, scopedStudentIds, scopedStudentIdsQuery } from "../../lib/auth";

/** Roster + runs, scoped to the classes the signed-in teacher can access. */
export async function GET(request: Request) {
  const auth = await requireTeacher(request);
  if (auth instanceof Response) return auth;
  try {
    const roster = new URL(request.url).searchParams.get("active") === "1";
    const studentIds = await scopedStudentIds(auth, roster);
    const data = await getScopedAcademyData(studentIds);
    if (!roster) return Response.json(data);
    const [accounts, { learners }] = await Promise.all([
      getDb().select({
        id: students.id, passwordSetupRequired: students.passwordSetupRequired,
        hasContactEmail: sql<boolean>`${students.contactEmail} IS NOT NULL`.mapWith(Boolean),
      }).from(students).where(and(eq(students.schoolId, auth.schoolId), inArray(students.id, scopedStudentIdsQuery(auth, true)))),
      schoolActivationStates(auth.schoolId),
    ]);
    const byId = new Map(accounts.map(item => [item.id, item]));
    return Response.json({ ...data, canAddContact: auth.role === "school_admin", students: data.students.map(student => ({
      ...student, ...byId.get(student.id), delivery: learners.get(student.id),
    })) });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to load academy data";
    return Response.json({ error: message }, { status: 500 });
  }
}
