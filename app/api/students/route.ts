import { capacityError, delegatedSchoolManagement } from "../../lib/access-state";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../../db";
import { ensureAcademySeeded } from "../../../db/academy";
import { classes } from "../../../db/schema";
import { canAccessClass, requireTeacher } from "../../lib/auth";
import { writeAudit } from "../../lib/audit";
import { AccountActivationError, createSchoolStudents } from "../../lib/school-account-activation";
import { createStudentsSchema, parseJson } from "../../lib/validation";
import { schoolContent } from "../../lib/content-access";

/**
 * Create student accounts in one of the teacher's classes.
 *
 * Authorization: an existing class must be one the teacher can access. A new
 * class may be created only by a school_admin (who owns every class in the
 * school). Each account receives a one-time activation link by email.
 */
export async function POST(request: Request) {
  const auth = await requireTeacher(request);
  if (auth instanceof Response) return auth;
  if (!await delegatedSchoolManagement(auth.schoolId)) return Response.json({ error: "Roster changes are managed by the platform owner." }, { status: 403 });
  try {

    await ensureAcademySeeded();
    const db = getDb();

    const parsed = await parseJson(request, createStudentsSchema);
    if (parsed.error) return parsed.error;

    const className = parsed.data.className.trim().toUpperCase();
    const access = await schoolContent(auth.schoolId);
    // Resolve the class within the teacher's own school.
    let [klass] = await db
      .select({ id: classes.id, grade: classes.grade })
      .from(classes)
      .where(and(eq(classes.schoolId, auth.schoolId), eq(classes.name, className)))
      .limit(1);

    if (!klass) {
      if (auth.role !== "school_admin") {
        return Response.json(
          { error: "That class does not exist. Ask a school admin to create it." },
          { status: 403 },
        );
      }
      const grade = Number.parseInt(className, 10);
      if (!Number.isInteger(grade) || !access.grades.includes(grade)) {
        return Response.json(
          { error: "Class name must start with an enabled grade, e.g. 7B." },
          { status: 400 },
        );
      }
      const section = className.replace(/^\d+/, "");
      [klass] = await db
        .insert(classes)
        .values({ schoolId: auth.schoolId, grade, section, name: className })
        .returning({ id: classes.id, grade: classes.grade });
    } else if (!(await canAccessClass(auth, klass.id))) {
      return Response.json(
        { error: "You are not assigned to that class." },
        { status: 403 },
      );
    }

    if (!access.grades.includes(klass.grade)) return Response.json({ error: "This grade is disabled in school curriculum settings." }, { status: 400 });
    const result = await createSchoolStudents(auth.schoolId, { id: klass.id, name: className }, parsed.data.students);
    await writeAudit({
      actorTeacherId: auth.id, action: "student.create", targetType: "class", targetId: klass.id,
      metadata: { className, count: result.students.length },
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof AccountActivationError) return Response.json({ error: error.message }, { status: error.status });
    const response = capacityError(error);
    if (response) return response;
    throw error;
  }
}
