import { z } from "zod";
import { delegatedSchoolManagement } from "../../../../lib/access-state";
import { getAccessibleStudent, requireTeacher } from "../../../../lib/auth";
import { writeAudit } from "../../../../lib/audit";
import { AccountActivationError, reissueSchoolAccountEmail } from "../../../../lib/school-account-activation";
import { parseJson } from "../../../../lib/validation";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireTeacher(request);
  if (auth instanceof Response) return auth;
  if (!await delegatedSchoolManagement(auth.schoolId)) return Response.json({ error: "Roster changes are managed by the platform owner." }, { status: 403 });

  const studentId = Number((await context.params).id);
  if (!Number.isSafeInteger(studentId) || studentId <= 0) return Response.json({ error: "Invalid student." }, { status: 400 });
  const student = await getAccessibleStudent(auth, studentId);
  if (!student) return Response.json({ error: "Student not found." }, { status: 404 });
  const parsed = await parseJson(request, z.object({ email: z.email().optional() }));
  if (parsed.error) return parsed.error;
  if (!student.contactEmail && auth.role !== "school_admin") {
    return Response.json({ error: "A school administrator must add an email for this student first." }, { status: 403 });
  }
  try {
    const result = await reissueSchoolAccountEmail(auth.schoolId, { studentId }, parsed.data.email);
    await writeAudit({ actorTeacherId: auth.id, action: "student.reset_password", targetType: "student", targetId: studentId });
    return Response.json(result);
  } catch (error) {
    if (error instanceof AccountActivationError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
