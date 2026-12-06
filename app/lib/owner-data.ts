import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db";
import { ensureMigrated } from "../../db/migrate";
import { classes, individualCustomers, invites, ownerAudit, ownerRequestReview, schoolAccess, schoolRequests, schools, schoolSettings, students, teachers } from "../../db/schema";
import { playableModules } from "../data/module-registry";
import { availableSchoolGrades, defaultSchoolGrades, schoolSubjects } from "./content-policy";
import { schoolActivationStates } from "./school-account-activation";
import { licenseOpen } from "./access-state";

export const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => z.string().trim().max(max);
const timestamp = z.number().int().min(0).max(253402300799999).nullable();
const grantStatus = z.enum(["draft", "active", "suspended", "archived"]);
export const profile = z.object({
  name: text(160).min(2),
  campus: text(120).default(""),
  contactName: text(120).default(""),
  contactEmail: z.union([z.email().max(254), z.literal("")]).default(""),
  academicYear: text(40).default(""),
  notes: text(2000).default(""),
});
export const grant = z.object({
  status: grantStatus,
  grades: z.array(z.number().int()).max(10),
  subjects: z.array(z.string()).max(6),
  moduleGrants: z.record(z.string(), z.array(text(200)).max(500)),
  startsAt: timestamp,
  endsAt: timestamp,
}).superRefine((value, ctx) => {
  const reject = (message: string) => ctx.addIssue({ code: "custom", message });
  if (value.grades.some(grade => !availableSchoolGrades.includes(grade))) reject("Choose grades available in the platform catalog.");
  if (value.subjects.some(subject => !schoolSubjects.includes(subject))) reject("Choose subjects available in the platform catalog.");
  if (value.startsAt !== null && value.endsAt !== null && value.startsAt >= value.endsAt) reject("The end date must be after the start date.");
  for (const [key, ids] of Object.entries(value.moduleGrants)) {
    const grade = Number(key);
    if (!value.grades.includes(grade) || String(grade) !== key || ids.some(id => !playableModules.some(module =>
      module.id === id && module.grades.includes(grade) && value.subjects.includes(module.strand)
    ))) reject(`Check the module selection for grade ${key}.`);
  }
  if (value.status === "active" && !Object.values(value.moduleGrants).some(ids => ids.length)) reject("Select at least one module before activating access.");
});
const seatLimit = z.number().int().nonnegative().max(1_000_000).nullable();
export const schoolGrant = z.object({
  grant,
  studentLimit: seatLimit,
  teacherLimit: seatLimit,
  sectionLimit: seatLimit,
  delegated: z.boolean(),
});
export type GrantInput = z.infer<typeof grant>;
export type SchoolGrantInput = z.infer<typeof schoolGrant>;
export type Profile = z.infer<typeof profile>;
export type Status = z.infer<typeof grantStatus>;

export function storeGrant(value: GrantInput) {
  return {
    status: value.status,
    grades: JSON.stringify([...new Set(value.grades)].sort((a, b) => a - b)),
    subjects: JSON.stringify([...new Set(value.subjects)]),
    moduleGrants: JSON.stringify(Object.fromEntries(Object.entries(value.moduleGrants).map(([grade, ids]) => [grade, [...new Set(ids)].sort()]))),
    startsAt: value.startsAt,
    endsAt: value.endsAt,
  };
}

export function readGrant(row: Pick<typeof schoolAccess.$inferSelect, "status" | "grades" | "subjects" | "moduleGrants" | "startsAt" | "endsAt">): GrantInput {
  return { status: row.status, grades: JSON.parse(row.grades), subjects: JSON.parse(row.subjects), moduleGrants: JSON.parse(row.moduleGrants), startsAt: row.startsAt, endsAt: row.endsAt };
}

export function emptyGrant(): GrantInput {
  return { status: "draft", grades: [], subjects: [], moduleGrants: {}, startsAt: null, endsAt: null };
}

export const ownerCatalog = {
  grades: availableSchoolGrades,
  subjects: schoolSubjects,
  modules: playableModules.filter(module => module.grades.some(grade => availableSchoolGrades.includes(grade))),
};

const activeStudents = sql<number>`(SELECT count(*) FROM students WHERE students.school_id = schools.id AND students.status = 'active')`;
const staffCount = sql<number>`(SELECT count(*) FROM teachers WHERE teachers.school_id = schools.id AND teachers.status IN ('active', 'pending'))`;
const reservedStaff = sql<number>`(SELECT count(*) FROM owner_staff_reservations WHERE school_id = schools.id)`;
const sections = sql<number>`(SELECT count(*) FROM classes WHERE classes.school_id = schools.id)`;

export async function ownerOverview() {
  await ensureMigrated();
  const db = getDb();
  const [schoolRows, customerRows, requests, history] = await Promise.all([
    db.select({ id: schools.id, name: schools.name, status: schoolAccess.status, endsAt: schoolAccess.endsAt, startsAt: schoolAccess.startsAt, studentLimit: schoolAccess.studentLimit, teacherLimit: schoolAccess.teacherLimit, sectionLimit: schoolAccess.sectionLimit, studentCount: activeStudents, teacherCount: staffCount, staffUsed: reservedStaff, sectionCount: sections })
      .from(schools).leftJoin(schoolAccess, eq(schools.id, schoolAccess.schoolId)).orderBy(asc(schools.name)),
    db.select({ id: individualCustomers.id, name: individualCustomers.name, email: individualCustomers.email, status: individualCustomers.status,
      startsAt: individualCustomers.startsAt, endsAt: individualCustomers.endsAt, activated: sql<boolean>`student_id IS NOT NULL`.mapWith(Boolean) })
      .from(individualCustomers).orderBy(asc(individualCustomers.name)),
    db.select({ request: schoolRequests, review: ownerRequestReview, schoolId: schoolAccess.schoolId })
      .from(schoolRequests).leftJoin(ownerRequestReview, eq(schoolRequests.id, ownerRequestReview.requestId)).leftJoin(schoolAccess, eq(schoolRequests.id, schoolAccess.requestId))
      .orderBy(desc(schoolRequests.id)),
    db.select().from(ownerAudit).orderBy(desc(ownerAudit.id)).limit(50),
  ]);
  return {
    serverNow: Date.now(),
    schools: schoolRows.map(school => ({ ...school, status: school.status ?? "active", open: school.status === null || licenseOpen({ ...school, status: school.status }) })),
    customers: customerRows.map(customer => ({ ...customer, open: licenseOpen(customer) })),
    requests,
    history,
  };
}

export async function ownerSchool(schoolId: number) {
  await ensureMigrated();
  const db = getDb();
  const [row] = await db.select({ school: schools, access: schoolAccess, settings: schoolSettings }).from(schools)
    .leftJoin(schoolAccess, eq(schoolAccess.schoolId, schools.id)).leftJoin(schoolSettings, eq(schoolSettings.schoolId, schools.id))
    .where(eq(schools.id, schoolId));
  if (!row) return null;
  const [classrooms, staff, learners, pending, history, activity, activations] = await Promise.all([
    db.select().from(classes).where(eq(classes.schoolId, schoolId)).orderBy(asc(classes.grade), asc(classes.section)),
    db.select({ id: teachers.id, name: teachers.name, email: teachers.email, status: teachers.status, role: teachers.role, passwordSetupRequired: teachers.passwordSetupRequired, classIds: sql<string>`(SELECT json_group_array(class_id) FROM teacher_classes JOIN classes ON classes.id = teacher_classes.class_id WHERE teacher_classes.teacher_id = teachers.id AND classes.school_id = teachers.school_id)` })
      .from(teachers).where(eq(teachers.schoolId, schoolId)).orderBy(asc(teachers.name)),
    db.select({ id: students.id, name: students.name, rollNo: students.rollNo, classId: students.classId, status: students.status, passwordSetupRequired: students.passwordSetupRequired, hasContactEmail: sql<boolean>`${students.contactEmail} IS NOT NULL`.mapWith(Boolean) })
      .from(students).where(eq(students.schoolId, schoolId)).orderBy(asc(students.className), asc(students.rollNo)),
    db.select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt })
      .from(invites).where(and(eq(invites.schoolId, schoolId), sql`${invites.acceptedAt} IS NULL AND ${invites.expiresAt} > ${Date.now()}`)),
    db.select().from(ownerAudit).where(eq(ownerAudit.schoolId, schoolId)).orderBy(desc(ownerAudit.id)).limit(100),
    db.get<{ completed: number }>(sql`SELECT count(*) AS completed FROM runs JOIN students ON students.id = runs.student_id WHERE students.school_id = ${schoolId} AND runs.status = 'completed'`),
    schoolActivationStates(schoolId),
  ]);
  const configuredGrades: number[] = row.settings ? JSON.parse(row.settings.grades) : defaultSchoolGrades;
  const settings = { grades: defaultSchoolGrades.filter(grade => configuredGrades.includes(grade)), subjects: row.settings ? JSON.parse(row.settings.subjects) as string[] : schoolSubjects };
  const fallback = {
    ...emptyGrant(), status: "active" as const,
    ...settings,
    moduleGrants: Object.fromEntries(settings.grades.map(grade => [grade, playableModules.filter(module => module.grades.includes(grade) && settings.subjects.includes(module.strand)).map(module => module.id)])),
  };
  return {
    id: row.school.id, name: row.school.name, demo: row.school.isDemo,
    profile: profile.parse({ name: row.school.name, ...row.access }),
    configuration: { grant: row.access ? readGrant(row.access) : fallback, studentLimit: row.access?.studentLimit ?? null,
      teacherLimit: row.access?.teacherLimit ?? null, sectionLimit: row.access?.sectionLimit ?? null, delegated: row.access?.delegated ?? true },
    managed: Boolean(row.access),
    revision: row.access?.revision ?? 0,
    classrooms, pending, history,
    learners: learners.map(account => ({ ...account, delivery: activations.learners.get(account.id) })),
    staff: staff.map(account => ({ ...account, delivery: activations.staff.get(account.id), classIds: JSON.parse(account.classIds) as number[] })),
    completedModules: activity?.completed ?? 0,
  };
}

export async function ownerCustomer(customerId: number) {
  await ensureMigrated();
  const db = getDb();
  const [row] = await db.select().from(individualCustomers).where(eq(individualCustomers.id, customerId));
  if (!row) return null;
  const history = await db.select().from(ownerAudit).where(and(eq(ownerAudit.target, String(customerId)), sql`${ownerAudit.action} LIKE 'customer.%'`))
    .orderBy(desc(ownerAudit.id)).limit(50);
  const activity = row.studentId ? await db.get<{ completed: number }>(sql`SELECT count(*) AS completed FROM runs WHERE student_id = ${row.studentId} AND status = 'completed'`) : null;
  return { id: row.id, name: row.name, email: row.email, activated: row.studentId !== null, revision: row.revision, grant: readGrant(row), history, completedModules: activity?.completed ?? 0 };
}

export function auditOwner(owner: string, action: string, schoolId: number | null, target: string | null, metadata: unknown = {}) {
  return getDb().insert(ownerAudit).values({ owner, action, schoolId, target, metadata: JSON.stringify(metadata), createdAt: Date.now() });
}
