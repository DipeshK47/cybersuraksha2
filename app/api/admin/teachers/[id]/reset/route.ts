import { delegatedSchoolManagement } from "../../../../../lib/access-state";
import { requireRole } from "../../../../../lib/auth";
import { writeAudit } from "../../../../../lib/audit";
import { AccountActivationError, reissueSchoolAccountEmail } from "../../../../../lib/school-account-activation";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(request, "school_admin");
  if (auth instanceof Response) return auth;
  if (!await delegatedSchoolManagement(auth.schoolId)) return Response.json({ error: "Roster changes are managed by the platform owner." }, { status: 403 });
  const teacherId = Number((await context.params).id);
  if (!Number.isSafeInteger(teacherId) || teacherId <= 0) return Response.json({ error: "Invalid staff account." }, { status: 400 });
  try {
    const result = await reissueSchoolAccountEmail(auth.schoolId, { teacherId });
    await writeAudit({ actorTeacherId: auth.id, action: "teacher.reset_password", targetType: "teacher", targetId: teacherId });
    return Response.json(result);
  } catch (error) {
    if (error instanceof AccountActivationError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
