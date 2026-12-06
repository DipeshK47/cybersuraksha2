import { writeBatch } from "../../../db/write-batch";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../../db";
import { ensureMigrated } from "../../../db/migrate";
import { classes, individualCustomers, invites, ownerRequestReview, schoolAccess, schoolRequests, schools, sessions, studentSessions, students, teacherClasses, teachers } from "../../../db/schema";
import { capacityError, licenseOpen } from "../../lib/access-state";
import { defaultSchoolGrades } from "../../lib/content-policy";
import { csvText } from "../../lib/csv";
import { inviteOwner, ownerAccessList, revokeOwner } from "../../lib/owner-accounts";
import { ownerIdentity, ownerRequestAllowed } from "../../lib/owner-auth";
import { auditOwner, grant, id, ownerCatalog, ownerCustomer, ownerOverview, ownerSchool, profile, schoolGrant, storeGrant } from "../../lib/owner-data";
import { hashSchoolAccountPassword } from "../../lib/password";
import { AccountActivationError, createSchoolStudents, createSchoolTeacher, isSchoolAccountDeliveryLocked, reissueSchoolAccountEmail } from "../../lib/school-account-activation";
import { randomToken, sha256Hex } from "../../lib/tokens";
import { createClassSchema, createStudentsSchema, parseJson, rejectCrossSiteJson, schoolAccountPasswordSchema } from "../../lib/validation";

const email = z.email().max(254).transform(value => value.toLowerCase());
const accountStatus = z.enum(["active", "suspended"]);
const staffIdentity = { schoolId: id, name: z.string().trim().min(2).max(120), email, role: z.enum(["teacher", "school_admin"]) };
const operation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("owner.invite"), email, canManageOwners: z.boolean().optional() }),
  z.object({ action: z.literal("owner.revoke"), email }),
  z.object({ action: z.literal("school.create"), profile, demo: z.boolean().default(false), requestId: id.optional() }),
  z.object({ action: z.literal("school.delete"), schoolId: id, confirmedName: z.string().min(2).max(160) }),
  z.object({ action: z.literal("school.update"), schoolId: id, revision: z.number().int().nonnegative(), profile, configuration: schoolGrant }),
  z.object({ action: z.literal("request.review"), requestId: id, status: z.enum(["contacted", "approved", "declined"]), notes: z.string().trim().max(2000) }),
  z.object({ action: z.literal("class.create"), schoolId: id, classroom: createClassSchema }),
  z.object({ action: z.literal("class.delete"), schoolId: id, classId: id }),
  z.object({ action: z.literal("teacher.invite"), ...staffIdentity }),
  z.object({ action: z.literal("teacher.demo.create"), ...staffIdentity, password: schoolAccountPasswordSchema }),
  z.object({ action: z.literal("teacher.reset"), schoolId: id, teacherId: id }),
  z.object({ action: z.literal("teacher.revokeInvite"), schoolId: id, inviteId: id }),
  z.object({ action: z.literal("teacher.status"), schoolId: id, teacherId: id, status: accountStatus }),
  z.object({ action: z.literal("teacher.classes"), schoolId: id, teacherId: id, classIds: z.array(id).max(90) }),
  z.object({ action: z.literal("students.import"), schoolId: id, classId: id, students: createStudentsSchema.shape.students }),
  z.object({ action: z.literal("student.reset"), schoolId: id, studentId: id, email: email.optional() }),
  z.object({ action: z.literal("student.status"), schoolId: id, studentId: id, status: accountStatus }),
  z.object({ action: z.literal("student.move"), schoolId: id, studentId: id, classId: id }),
  z.object({ action: z.literal("school.export"), schoolId: id }),
  z.object({ action: z.literal("customer.create"), name: z.string().trim().min(2).max(160), email }),
  z.object({ action: z.literal("customer.update"), customerId: id, revision: z.number().int().nonnegative(), name: z.string().trim().min(2).max(160), grant }),
  z.object({ action: z.literal("customer.activate"), customerId: id }),
]);

function problem(error: string, status: number) {
  return Response.json({ error }, { status });
}

export async function GET(request: Request) {
  const owner = ownerRequestAllowed(request) ? await ownerIdentity(request.headers) : null;
  if (!owner) return problem("Owner sign-in required.", 403);
  const search = new URL(request.url).searchParams;
  const school = search.get("school");
  const customer = search.get("customer");
  if (school || customer) {
    const target = id.safeParse(Number(school ?? customer));
    if (!target.success || (school && customer)) return problem("Choose a valid account.", 400);
    const data = await (school ? ownerSchool(target.data) : ownerCustomer(target.data));
    return data ? Response.json(data) : problem("Account not found.", 404);
  }
  return Response.json({ ...await ownerOverview(), catalog: ownerCatalog, ownerAccess: owner.canManageOwners ? await ownerAccessList(owner) : null });
}

type Operation = z.infer<typeof operation>;

export async function POST(request: Request) {
  const crossSite = rejectCrossSiteJson(request);
  if (crossSite) return crossSite;
  const owner = ownerRequestAllowed(request) ? await ownerIdentity(request.headers) : null;
  if (!owner) return problem("Owner sign-in required.", 403);
  const parsed = await parseJson(request, operation);
  if (parsed.error) return parsed.error;
  await ensureMigrated();
  const input = parsed.data;
  const origin = new URL(request.url).origin;
  try {
    if (input.action === "owner.invite" || input.action === "owner.revoke") {
      if (!owner.canManageOwners) return problem("Your account doesn’t have permission to manage owners.", 403);
      return input.action === "owner.invite"
        ? await inviteOwner(owner, input.email, origin, input.canManageOwners)
        : await revokeOwner(owner, input.email);
    }
    return await runOperation(owner.email, input, origin);
  } catch (error) {
    if (error instanceof AccountActivationError) return problem(error.message, error.status);
    const capacity = capacityError(error);
    if (capacity) return capacity;
    const detail = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : String(error);
    if (detail.includes("UNIQUE constraint failed")) return problem("That school code, email, class, or roll number is already in use. Refresh and try again.", 409);
    throw error;
  }
}

async function runOperation(owner: string, input: Exclude<Operation, { action: "owner.invite" | "owner.revoke" }>, origin: string): Promise<Response> {
  const db = getDb();
  if (input.action === "school.create") {
    if (input.requestId) {
      if (input.demo) return problem("Create demo schools separately from school requests.", 400);
      const [linked] = await db.select({ id: schoolAccess.schoolId }).from(schoolAccess).where(eq(schoolAccess.requestId, input.requestId));
      if (linked) return Response.json({ id: linked.id });
      const [review] = await db.select().from(ownerRequestReview).where(eq(ownerRequestReview.requestId, input.requestId));
      if (review?.status !== "approved") return problem("Approve the request before creating a school.", 409);
    }
    const { name, ...details } = input.profile;
    const code = `school-${crypto.randomUUID()}`;
    const created = await writeBatch([
      db.insert(schools).values({ name, slug: code, isDemo: input.demo }).returning({ id: schools.id }),
      db.insert(schoolAccess).values({ schoolId: sql`(SELECT id FROM schools WHERE slug = ${code})`, requestId: input.requestId, ...details }),
      sql`INSERT INTO owner_audit (owner, action, school_id, target, metadata, created_at)
        SELECT ${owner}, 'school.create', id, slug, '{}', ${Date.now()} FROM schools WHERE slug = ${code}`,
    ]);
    return Response.json({ id: created[0].results[0].id }, { status: 201 });
  }
  if (input.action === "request.review") {
    const [exists] = await db.select({ id: schoolRequests.id }).from(schoolRequests).where(eq(schoolRequests.id, input.requestId));
    if (!exists) return problem("School request not found.", 404);
    const [linked] = await db.select({ id: schoolAccess.schoolId }).from(schoolAccess).where(eq(schoolAccess.requestId, input.requestId));
    if (linked) return problem("This request has already been converted.", 409);
    await db.batch([
      db.insert(ownerRequestReview).values({ requestId: input.requestId, status: input.status, notes: input.notes })
        .onConflictDoUpdate({ target: ownerRequestReview.requestId, set: { status: input.status, notes: input.notes } }),
      auditOwner(owner, input.action, null, String(input.requestId), { status: input.status }),
    ]);
    return Response.json({ ok: true });
  }
  if (input.action === "customer.create") {
    const created = await writeBatch([
      db.insert(individualCustomers).values({ name: input.name, email: input.email }).returning({ id: individualCustomers.id }),
      sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
        SELECT ${owner}, 'customer.create', CAST(id AS TEXT), '{}', ${Date.now()} FROM individual_customers WHERE email = ${input.email}`,
    ]);
    return Response.json({ id: created[0].results[0].id }, { status: 201 });
  }
  if (input.action === "customer.update" || input.action === "customer.activate") return customerOperation(owner, input, origin);
  const schoolId = input.schoolId;
  if (input.action === "school.update") return updateSchool(owner, input);
  const [school] = await db.select({ name: schools.name, slug: schools.slug, demo: schools.isDemo, grant: schoolAccess }).from(schools)
    .leftJoin(schoolAccess, eq(schools.id, schoolAccess.schoolId)).where(eq(schools.id, schoolId));
  if (!school) return problem("School not found.", 404);
  if (input.action === "school.delete") {
    if (input.confirmedName !== school.name) return problem("Enter the school's exact name to delete it.", 400);
    const [deleted] = await writeBatch([
      db.delete(schools).where(and(eq(schools.id, schoolId), eq(schools.name, input.confirmedName))),
      sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
        SELECT ${owner}, ${input.action}, ${String(schoolId)}, ${JSON.stringify({ name: school.name, slug: school.slug })}, ${Date.now()}
        WHERE changes() = 1`,
    ]);
    if (!deleted.meta.changes) return problem("The school changed. Refresh before deleting it.", 409);
    return Response.json({ ok: true });
  }
  if (input.action === "school.export") {
    const rows = await db.select({ id: students.id, name: students.name, className: students.className, rollNo: students.rollNo, status: students.status })
      .from(students).where(eq(students.schoolId, schoolId));
    await auditOwner(owner, input.action, schoolId, null, { count: rows.length });
    const csv = csvText([["ID", "Name", "Class", "Roll number", "Status"], ...rows.map(row => [row.id, row.name, row.className, row.rollNo, row.status])]);
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="school-${schoolId}-roster.csv"` } });
  }
  if (school.grant?.status === "archived") return problem("Restore this school before changing its classroom or accounts.", 409);
  if (input.action === "teacher.invite") {
    if (await isSchoolAccountDeliveryLocked(schoolId)) return problem("Restore this school before inviting staff.", 409);
    const teacher = await createSchoolTeacher({ schoolId, name: input.name, email: input.email, role: input.role });
    await auditOwner(owner, "teacher.create", schoolId, String(teacher.id), { role: input.role });
    return Response.json({ teacher, activation: "queued" }, { status: 201 });
  }
  if (input.action === "teacher.demo.create") {
    if (!school.demo) return problem("Manual passwords are available for demo schools only.", 403);
    if (school.grant?.status === "suspended") return problem("Restore this school before adding staff.", 409);

    const { name, email, role, password } = input;
    const passwordHash = await hashSchoolAccountPassword(password);
    const [created] = await writeBatch([
      sql`INSERT INTO teachers (school_id, name, email, role, status, password_hash)
        SELECT id, ${name}, ${email}, ${role}, 'active', ${passwordHash} FROM schools WHERE id = ${schoolId} AND is_demo = 1
        AND NOT EXISTS (SELECT 1 FROM school_access WHERE school_id = ${schoolId} AND status IN ('archived', 'suspended'))
        RETURNING id`,
      sql`INSERT INTO owner_audit (owner, action, school_id, target, metadata, created_at)
        SELECT ${owner}, ${input.action}, ${schoolId}, CAST(last_insert_rowid() AS TEXT), ${JSON.stringify({ role })}, ${Date.now()}
        WHERE changes() = 1`,
    ]);
    if (!created.results.length) return problem("The school changed. Refresh before adding staff.", 409);
    return Response.json({ id: created.results[0].id }, { status: 201 });
  }
  if (input.action === "teacher.reset") {
    const result = await reissueSchoolAccountEmail(schoolId, { teacherId: input.teacherId });
    await auditOwner(owner, input.action, schoolId, String(input.teacherId));
    return Response.json(result);
  }
  if (input.action === "teacher.revokeInvite") {
    await db.batch([
      db.delete(invites).where(and(eq(invites.schoolId, schoolId), eq(invites.id, input.inviteId), isNull(invites.acceptedAt))),
      auditOwner(owner, input.action, schoolId, String(input.inviteId)),
    ]);
    return Response.json({ ok: true });
  }
  if (input.action === "teacher.classes" || input.action === "teacher.status") {
    const [teacher] = await db.select({ id: teachers.id, status: teachers.status }).from(teachers).where(and(eq(teachers.id, input.teacherId), eq(teachers.schoolId, schoolId)));
    if (!teacher) return problem("Teacher not found in this school.", 404);
    if (input.action === "teacher.classes") {
      const unique = [...new Set(input.classIds)];
      const eligible = unique.length ? await db.select({ id: classes.id }).from(classes)
        .where(and(eq(classes.schoolId, schoolId), inArray(classes.id, unique))) : [];
      if (eligible.length !== unique.length) return problem("Choose sections from this school.", 400);
      await db.batch([
        db.delete(teacherClasses).where(eq(teacherClasses.teacherId, teacher.id)),
        ...unique.map(classId => db.insert(teacherClasses).values({ teacherId: teacher.id, classId })),
        auditOwner(owner, input.action, schoolId, String(teacher.id), { classIds: unique }),
      ]);
    } else {
      await db.batch([
        db.update(teachers).set({ status: input.status }).where(and(eq(teachers.id, teacher.id), eq(teachers.schoolId, schoolId))),
        db.delete(sessions).where(eq(sessions.teacherId, teacher.id)),
        auditOwner(owner, input.action, schoolId, String(teacher.id), { from: teacher.status, to: input.status }),
      ]);
    }
    return Response.json({ ok: true });
  }
  if (input.action === "class.delete") {
    const { classId } = input;
    const [room] = await db.select({ name: classes.name, grade: classes.grade }).from(classes)
      .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)));
    if (!room) return problem("Section not found in this school.", 404);

    const [deleted] = await writeBatch([
      sql`DELETE FROM classes WHERE id = ${classId} AND school_id = ${schoolId}
        AND NOT EXISTS (SELECT 1 FROM students WHERE class_id = classes.id)
        AND NOT EXISTS (SELECT 1 FROM students WHERE school_id = classes.school_id AND class_name = classes.name)
        AND NOT EXISTS (SELECT 1 FROM assignments WHERE class_id = classes.id)`,
      sql`INSERT INTO owner_audit (owner, action, school_id, target, metadata, created_at)
        SELECT ${owner}, ${input.action}, ${schoolId}, ${String(classId)}, ${JSON.stringify(room)}, ${Date.now()}
        WHERE changes() = 1`,
    ]);
    if (!deleted.meta.changes) return problem("Sections with students or assignments cannot be deleted. Refresh to check if the section is still listed.", 409);
    return Response.json({ ok: true });
  }
  const allowedGrades: number[] = school.grant ? JSON.parse(school.grant.grades) : defaultSchoolGrades;
  if (input.action === "class.create") {
    const { grade } = input.classroom;
    if (!allowedGrades.includes(grade) || !ownerCatalog.grades.includes(grade)) return problem("Grant this grade before creating its classroom.", 409);
    const section = (input.classroom.section ?? "").trim().toUpperCase();
    const name = (input.classroom.name ?? `${grade}${section}`).trim().toUpperCase();
    const created = await db.batch([
      db.insert(classes).values({ schoolId, grade, section, name }).returning({ id: classes.id }),
      auditOwner(owner, input.action, schoolId, name),
    ]);
    return Response.json({ id: created[0][0].id }, { status: 201 });
  }
  if (input.action === "students.import") {
    const [classroom] = await db.select().from(classes).where(and(eq(classes.id, input.classId), eq(classes.schoolId, schoolId)));
    if (!classroom || !allowedGrades.includes(classroom.grade) || !ownerCatalog.grades.includes(classroom.grade)) return problem("Choose a granted classroom in this school.", 400);
    if (await isSchoolAccountDeliveryLocked(schoolId)) return problem("Restore this school before enrolling students.", 409);
    const result = await createSchoolStudents(schoolId, classroom, input.students);
    await auditOwner(owner, input.action, schoolId, String(classroom.id), { created: result.students.length, skipped: result.skipped });
    return Response.json(result, { status: 201 });
  }
  const [student] = await db.select({ id: students.id, status: students.status, name: students.name, rollNo: students.rollNo, className: students.className, classId: students.classId })
    .from(students).where(and(eq(students.id, input.studentId), eq(students.schoolId, schoolId)));
  if (!student) return problem("Student not found in this school.", 404);
  if (input.action === "student.reset") {
    const result = await reissueSchoolAccountEmail(schoolId, { studentId: student.id }, input.email);
    await auditOwner(owner, input.action, schoolId, String(student.id));
    return Response.json(result);
  }
  if (input.action === "student.move") {
    const [target] = await db.select().from(classes).where(and(eq(classes.id, input.classId), eq(classes.schoolId, schoolId)));
    if (!target || !allowedGrades.includes(target.grade) || !ownerCatalog.grades.includes(target.grade)) return problem("Choose a granted classroom in this school.", 400);
    await db.batch([
      db.update(students).set({ classId: target.id, className: target.name }).where(eq(students.id, student.id)),
      db.delete(studentSessions).where(eq(studentSessions.studentId, student.id)),
      auditOwner(owner, input.action, schoolId, String(student.id), { from: student.classId, to: target.id }),
    ]);
  } else {
    await db.batch([
      db.update(students).set({ status: input.status }).where(eq(students.id, student.id)),
      db.delete(studentSessions).where(eq(studentSessions.studentId, student.id)),
      auditOwner(owner, input.action, schoolId, String(student.id), { from: student.status, to: input.status }),
    ]);
  }
  return Response.json({ ok: true });
}

async function updateSchool(owner: string, input: Extract<Operation, { action: "school.update" }>) {
  const db = getDb();
  const school = await ownerSchool(input.schoolId);
  if (!school) return problem("School not found.", 404);
  if (school.revision !== input.revision) return problem("This school changed in another tab. Reload before saving.", 409);
  const { name, ...details } = input.profile;
  const { grant: value, ...limits } = input.configuration;
  const revision = input.revision + 1;
  const updated = { ...details, ...limits, ...storeGrant(value), revision };
  const target = String(input.schoolId);
  const metadata = JSON.stringify({ from: school.configuration, to: input.configuration, profileChanged: Object.keys(input.profile).filter(key => input.profile[key as keyof typeof input.profile] !== school.profile[key as keyof typeof school.profile]) });
  const revoke = !licenseOpen(value) || !licenseOpen(school.configuration.grant);
  const audit = sql`INSERT INTO owner_audit (owner, action, school_id, target, metadata, created_at)
    SELECT ${owner}, 'school.update', ${input.schoolId}, ${target}, ${metadata}, ${Date.now()} WHERE changes() = 1`;
  const rename = sql`UPDATE schools SET name = ${name} WHERE id = ${input.schoolId} AND changes() = 1`;
  const update = school.managed
    ? db.update(schoolAccess).set(updated).where(and(eq(schoolAccess.schoolId, input.schoolId), eq(schoolAccess.revision, input.revision))).returning({ revision: schoolAccess.revision })
    : db.insert(schoolAccess).values({ schoolId: input.schoolId, ...updated }).onConflictDoNothing().returning({ revision: schoolAccess.revision });
  const previous = school.configuration.grant;
  const newGrades = value.grades.filter(grade => !previous.grades.includes(grade));
  const newGradeModules = new Set(newGrades.flatMap(grade => value.moduleGrants[grade] ?? []));
  const newSubjects = value.subjects.filter(subject => !previous.subjects.includes(subject)
    || ownerCatalog.modules.some(module => module.strand === subject && newGradeModules.has(module.id)));
  const curriculum = newGrades.length || newSubjects.length ? [
    sql`UPDATE school_settings SET
      grades = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(school_settings.grades) UNION SELECT value FROM json_each(${JSON.stringify(newGrades)}))),
      subjects = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(school_settings.subjects) UNION SELECT value FROM json_each(${JSON.stringify(newSubjects)})))
      WHERE school_id = ${input.schoolId} AND changes() = 1`,
  ] : [];
  const changes = await writeBatch([update, audit, rename, ...curriculum, ...(revoke ? [
    sql`DELETE FROM sessions WHERE teacher_id IN (SELECT id FROM teachers WHERE school_id = ${input.schoolId}) AND EXISTS (SELECT 1 FROM school_access WHERE school_id = ${input.schoolId} AND revision = ${revision})`,
    sql`DELETE FROM student_sessions WHERE student_id IN (SELECT id FROM students WHERE school_id = ${input.schoolId}) AND EXISTS
      (SELECT 1 FROM school_access WHERE school_id = ${input.schoolId} AND revision = ${revision})`,
  ] : [])]);
  if (!changes[0].results.length) return problem("This school changed in another tab. Reload before saving.", 409);
  return Response.json({ revision });
}

async function customerOperation(owner: string, input: Extract<Operation, { action: "customer.update" | "customer.activate" }>, origin: string) {
  const db = getDb();
  const [customer] = await db.select().from(individualCustomers).where(eq(individualCustomers.id, input.customerId));
  if (!customer) return problem("Customer not found.", 404);
  if (input.action === "customer.activate") {
    if (customer.status === "archived" || customer.status === "suspended") return problem("Restore this customer before issuing an activation link.", 409);
    const token = randomToken();
    const activationExpiresAt = Date.now() + 48 * 3_600_000;
    await db.batch([
      db.update(individualCustomers).set({ activationHash: await sha256Hex(token), activationExpiresAt }).where(eq(individualCustomers.id, customer.id)),
      auditOwner(owner, input.action, null, String(customer.id), { activationExpiresAt }),
    ]);
    return Response.json({ acceptUrl: `${origin}/customer-login#token=${token}`, activationExpiresAt });
  }
  if (customer.revision !== input.revision) return problem("This customer changed in another tab. Reload before saving.", 409);
  const revision = input.revision + 1;
  const revoked = input.grant.status === "suspended" || input.grant.status === "archived";
  const metadata = JSON.stringify({ from: { status: customer.status, startsAt: customer.startsAt, endsAt: customer.endsAt }, to: input.grant, nameChanged: customer.name !== input.name });
  const updated = await writeBatch([
    db.update(individualCustomers).set({
      ...storeGrant(input.grant), name: input.name, revision,
      ...(revoked ? { activationHash: null, activationExpiresAt: null } : {}),
    }).where(and(eq(individualCustomers.id, customer.id), eq(individualCustomers.revision, input.revision))).returning({ id: individualCustomers.id }),
    sql`INSERT INTO owner_audit (owner, action, target, metadata, created_at)
      SELECT ${owner}, 'customer.update', ${String(customer.id)}, ${metadata}, ${Date.now()} WHERE changes() = 1`,
    ...(customer.studentId ? [
      sql`UPDATE students SET name = ${input.name} WHERE id = ${customer.studentId} AND school_id IS NULL AND changes() = 1`,
    ] : []),
    ...(customer.studentId && (!licenseOpen(input.grant) || !licenseOpen(customer)) ? [
      sql`DELETE FROM student_sessions WHERE student_id = ${customer.studentId} AND changes() = 1`,
    ] : []),
  ]);
  return updated[0].results.length ? Response.json({ revision }) : problem("This customer changed in another tab. Reload before saving.", 409);
}
