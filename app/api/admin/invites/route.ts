import { capacityError, delegatedSchoolManagement } from "../../../lib/access-state";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { invites } from "../../../../db/schema";
import { requireRole } from "../../../lib/auth";
import { writeAudit } from "../../../lib/audit";
import { AccountActivationError, createSchoolTeacher, isSchoolAccountDeliveryLocked } from "../../../lib/school-account-activation";
import { inviteSchema, parseJson } from "../../../lib/validation";

/** List invites issued for the admin's school (no token material exposed). */
export async function GET(request: Request) {
  const auth = await requireRole(request, "school_admin");
  if (auth instanceof Response) return auth;

  const rows = await getDb()
    .select({
      id: invites.id,
      email: invites.email,
      role: invites.role,
      acceptedAt: invites.acceptedAt,
      expiresAt: invites.expiresAt,
      createdAt: invites.createdAt,
    })
    .from(invites)
    .where(eq(invites.schoolId, auth.schoolId))
    .orderBy(desc(invites.id));

  return Response.json({ invites: rows });
}

/** Create a pending staff account and queue its activation email. */
export async function POST(request: Request) {
  const auth = await requireRole(request, "school_admin");
  if (auth instanceof Response) return auth;
  if (!await delegatedSchoolManagement(auth.schoolId)) return Response.json({ error: "Roster changes are managed by the platform owner." }, { status: 403 });
  if (await isSchoolAccountDeliveryLocked(auth.schoolId)) return Response.json({ error: "School access is paused." }, { status: 409 });
  const parsed = await parseJson(request, inviteSchema);
  if (parsed.error) return parsed.error;
  try {
    const teacher = await createSchoolTeacher({ schoolId: auth.schoolId, ...parsed.data, role: parsed.data.role ?? "teacher" });
    await writeAudit({ actorTeacherId: auth.id, action: "teacher.create", targetType: "teacher", targetId: teacher.id, metadata: { role: teacher.role } });
    return Response.json({ teacher, activation: "queued" }, { status: 201 });
  } catch (error) {
    if (error instanceof AccountActivationError) return Response.json({ error: error.message }, { status: error.status });
    const capacity = capacityError(error);
    if (capacity) return capacity;
    throw error;
  }
}
