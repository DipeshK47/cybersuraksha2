import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, inChunks } from ".";
import { ensureMigrated } from "./migrate";
import { classes, ownerAudit, runs, schools, students, teacherClasses, teachers } from "./schema";
import { hashPassword } from "../app/lib/password";
import { DEMO_TEACHER_PASSWORD_HASH, UNUSABLE_STUDENT_HASH } from "../app/lib/demo-account";
import { SAMPLE_SCHOOL, SAMPLE_STUDENTS, SAMPLE_TEACHERS } from "../app/lib/sample-school";

/**
 * Database bootstrap for an empty database. Two mutually exclusive paths:
 *
 *   Demo    — one school, its classes, a well-known school-admin, a plain
 *             teacher assigned to the demo classes, and sample students/runs so
 *             the dashboards are explorable. Development only.
 *   Real    — a single school_admin provisioned from environment variables,
 *             for an actual deployment. No demo password ever exists.
 *
 * The demo path is OFF in a production build unless CYBERSURAKSHA_DEMO_SEED=1 is
 * set deliberately, so `Teacher@123` cannot be created against real data.
 */

const DEMO_SCHOOL = {
  name: "Delhi Public School, R.K. Puram",
  slug: "dps-rkp",
};

// Well-known development account. Never created in production — see demoSeedAllowed().
const DEMO_ADMIN = {
  name: "Rohit Kapoor",
  email: "admin@dpsrkp.edu.in",
  password: "Admin@123",
  role: "school_admin" as const,
};

// Plain teacher: sees only the demo classes and has no admin console.
const DEMO_TEACHER = {
  name: "Ananya Sharma",
  email: "teacher@dpsrkp.edu.in",
  password: "Teacher@123",
  role: "teacher" as const,
};

// Production demo (CYBERSURAKSHA_DEMO_TEACHER=1): a separate demo school with ONLY a plain
// teacher login (no demo admin) and sample students nobody can sign in as. Safe to run
// next to real schools: school/class scoping keeps its data apart.
// Grades the production demo teacher can open (every class the app serves).
const DEMO_GRADES = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const SAFE_DEMO_SCHOOL = {
  name: "CyberShiksha Demo School",
  slug: "cybershiksha-demo",
};

function demoTeacherEnabled(): boolean {
  return process.env.CYBERSURAKSHA_DEMO_TEACHER === "1";
}

function demoSeedAllowed(): boolean {
  if (process.env.CYBERSURAKSHA_DEMO_SEED === "1") return true;
  return process.env.NODE_ENV !== "production";
}

/** Production bootstrap credentials, when fully configured. */
function realAdminFromEnv() {
  const email = process.env.CYBERSURAKSHA_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.CYBERSURAKSHA_ADMIN_PASSWORD;
  if (!email || !password) return null;
  return {
    email,
    password,
    name: process.env.CYBERSURAKSHA_ADMIN_NAME?.trim() || "School Admin",
    schoolName: process.env.CYBERSURAKSHA_SCHOOL_NAME?.trim() || "CyberShiksha School",
  };
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "school"
  );
}

const seedStudents = [
  { className: "7A", rollNo: "20", name: "Aarav Mehta", accessCode: "DPS20SAFE" },
  { className: "7A", rollNo: "21", name: "Diya Sharma", accessCode: "DPS21SAFE" },
  { className: "7A", rollNo: "22", name: "Kabir Singh", accessCode: "DPS22SAFE" },
  { className: "7A", rollNo: "23", name: "Navya Gupta", accessCode: "DPS23SAFE" },
  { className: "7A", rollNo: "24", name: "Riya Joshi", accessCode: "DPS24SAFE" },
  { className: "8B", rollNo: "31", name: "Ananya Iyer", accessCode: "DPS31SAFE" },
  { className: "8B", rollNo: "32", name: "Vivaan Verma", accessCode: "DPS32SAFE" },
  { className: "8B", rollNo: "33", name: "Meher Reddy", accessCode: "DPS33SAFE" },
  { className: "8B", rollNo: "34", name: "Ishaan Gupta", accessCode: "DPS34SAFE" },
];

const seedRuns = [
  { rollNo: "20", moduleId: "a1", rank: "GHOST", leaks: 0, drill: 90, recall: 83, path: "careful", durationSeconds: 594 },
  { rollNo: "21", moduleId: "a1", rank: "GUARDED", leaks: 1, drill: 80, recall: 100, path: "careful", durationSeconds: 548 },
  { rollNo: "22", moduleId: "a1", rank: "GHOST", leaks: 0, drill: 100, recall: 100, path: "careful", durationSeconds: 650 },
  { rollNo: "23", moduleId: "a1", rank: "LEAKY", leaks: 3, drill: 40, recall: 50, path: "overshare", durationSeconds: 274 },
  { rollNo: "24", moduleId: "a1", rank: "GHOST", leaks: 1, drill: 90, recall: 83, path: "careful", durationSeconds: 663 },
  { rollNo: "31", moduleId: "a1", rank: "GUARDED", leaks: 1, drill: 80, recall: 84, path: "careful", durationSeconds: 505 },
  { rollNo: "32", moduleId: "a1", rank: "GHOST", leaks: 0, drill: 90, recall: 92, path: "careful", durationSeconds: 615 },
  { rollNo: "33", moduleId: "a1", rank: "GUARDED", leaks: 2, drill: 70, recall: 75, path: "careful", durationSeconds: 480 },
];

/** Public-safe student shape — never includes the password hash. */
export type SafeStudent = {
  id: number;
  schoolId: number | null;
  classId: number | null;
  className: string;
  rollNo: string;
  name: string;
};

const safeStudentColumns = {
  id: students.id,
  schoolId: students.schoolId,
  classId: students.classId,
  className: students.className,
  rollNo: students.rollNo,
  name: students.name,
} as const;

let seedPromise: Promise<void> | null = null;

export function ensureAcademySeeded(): Promise<void> {
  seedPromise ??= seedAcademy().catch((error) => {
    seedPromise = null;
    throw error;
  });
  return seedPromise;
}

async function seedAcademy(): Promise<void> {
  await ensureMigrated();
  await seedMainAccounts();
  // The "Sample" school demo accounts (Udyan, Nilesh, Anshi, Maahi): opt-in in production.
  // Seeded last so it never takes the row ids the main seed has always had.
  if (sampleSchoolEnabled()) await seedSampleSchool();
}

// A fresh isolate must not recreate a school that the owner deleted.
async function schoolWasDeleted(slug: string): Promise<boolean> {
  const [deletion] = await getDb().select({ id: ownerAudit.id }).from(ownerAudit)
    .where(and(eq(ownerAudit.action, "school.delete"), sql`json_extract(${ownerAudit.metadata}, '$.slug') = ${slug}`)).limit(1);
  return Boolean(deletion);
}

async function seedMainAccounts(): Promise<void> {
  const realAdmin = realAdminFromEnv();
  if (realAdmin) await seedRealAdmin(realAdmin);
  else if (demoSeedAllowed()) return seedDemoAcademy(false);
  // The opt-in production demo login; it never creates a demo admin.
  if (demoTeacherEnabled()) await seedDemoAcademy(true);
}

function sampleSchoolEnabled(): boolean {
  return process.env.CYBERSURAKSHA_SAMPLE_SCHOOL === "1" || demoSeedAllowed();
}

/**
 * Seed the "Sample" school: two plain teachers, each assigned to one class, and one
 * student in each class with a working login. Idempotent: existing rows are left as
 * they are (so a password changed later is never reset).
 */
async function seedSampleSchool(): Promise<void> {
  const db = getDb();

  let [school] = await db.select().from(schools).where(eq(schools.slug, SAMPLE_SCHOOL.slug)).limit(1);
  if (!school) {
    if (await schoolWasDeleted(SAMPLE_SCHOOL.slug)) return;
    [school] = await db.insert(schools).values({ ...SAMPLE_SCHOOL, isDemo: true }).returning();
  }

  const classNames = Array.from(new Set(SAMPLE_STUDENTS.map((s) => s.className)));
  const existingClasses = await db
    .select({ id: classes.id, name: classes.name })
    .from(classes)
    .where(eq(classes.schoolId, school.id));
  const classByName = new Map(existingClasses.map((row) => [row.name, row.id]));
  const missingClasses = classNames.filter((name) => !classByName.has(name));
  if (missingClasses.length) {
    const inserted = await db
      .insert(classes)
      .values(missingClasses.map((name) => ({
        schoolId: school.id,
        grade: Number.parseInt(name, 10),
        section: name.replace(/^\d+/, ""),
        name,
      })))
      .returning({ id: classes.id, name: classes.name });
    for (const row of inserted) classByName.set(row.name, row.id);
  }

  for (const account of SAMPLE_TEACHERS) {
    let [row] = await db
      .select({ id: teachers.id, schoolId: teachers.schoolId })
      .from(teachers)
      .where(eq(teachers.email, account.email))
      .limit(1);
    if (!row) {
      [row] = await db.insert(teachers).values({
        schoolId: school.id,
        name: account.name,
        email: account.email,
        passwordHash: account.passwordHash,
        role: "teacher",
        status: "active",
        emailVerifiedAt: new Date().toISOString(),
      }).returning({ id: teachers.id, schoolId: teachers.schoolId });
    }
    // Never attach classes to an account that belongs to another school.
    if (row.schoolId !== school.id) continue;
    await db.insert(teacherClasses)
      .values(account.classNames.map((name) => ({ teacherId: row.id, classId: classByName.get(name)! })))
      .onConflictDoNothing();
  }

  await db.insert(students)
    .values(SAMPLE_STUDENTS.map((student) => ({
      schoolId: school.id,
      classId: classByName.get(student.className) ?? null,
      className: student.className,
      rollNo: student.rollNo,
      name: student.name,
      passwordHash: student.passwordHash,
    })))
    .onConflictDoNothing();
}

/**
 * Provision the first school_admin for a real deployment. Idempotent: does
 * nothing once that account exists.
 */
async function seedRealAdmin(admin: {
  email: string;
  password: string;
  name: string;
  schoolName: string;
}): Promise<void> {
  const db = getDb();
  const [existing] = await db
    .select({ id: teachers.id })
    .from(teachers)
    .where(eq(teachers.email, admin.email))
    .limit(1);
  if (existing) return;

  const slug = slugify(admin.schoolName);
  let [school] = await db
    .select()
    .from(schools)
    .where(eq(schools.slug, slug))
    .limit(1);
  if (!school) {
    if (await schoolWasDeleted(slug)) return;
    [school] = await db
      .insert(schools)
      .values({ name: admin.schoolName, slug })
      .returning();
  }

  await db.insert(teachers).values({
    schoolId: school.id,
    name: admin.name,
    email: admin.email,
    passwordHash: await hashPassword(admin.password),
    role: "school_admin",
    status: "active",
    emailVerifiedAt: new Date().toISOString(),
  });
}

/**
 * Password hash for a demo account. The safe production demo uses the precomputed
 * hash of the public demo password (no hashing CPU on the first request), unless
 * CYBERSURAKSHA_DEMO_TEACHER_PASSWORD asks for a different one.
 */
async function demoAccountHash(account: { password: string }, safe: boolean): Promise<string> {
  if (!safe) return hashPassword(account.password);
  const custom = process.env.CYBERSURAKSHA_DEMO_TEACHER_PASSWORD;
  return custom ? hashPassword(custom) : DEMO_TEACHER_PASSWORD_HASH;
}

async function seedDemoAcademy(safe: boolean): Promise<void> {
  const db = getDb();
  const demoSchool = safe ? SAFE_DEMO_SCHOOL : DEMO_SCHOOL;

  // 1. School
  let [school] = await db
    .select()
    .from(schools)
    .where(eq(schools.slug, demoSchool.slug))
    .limit(1);
  if (!school) {
    if (await schoolWasDeleted(demoSchool.slug)) return;
    [school] = await db.insert(schools).values({ ...demoSchool, isDemo: true }).returning();
  }

  // 2. School-admin and plain teacher. A database seeded before the split has the
  //    teacher login as school_admin, so the role is corrected on every run.
  const teacherIdByEmail = new Map<string, number>();
  for (const account of safe ? [DEMO_TEACHER] : [DEMO_ADMIN, DEMO_TEACHER]) {
    let [row] = await db
      .select({ id: teachers.id, role: teachers.role })
      .from(teachers)
      .where(eq(teachers.email, account.email))
      .limit(1);
    if (!row) {
      [row] = await db.insert(teachers).values({
        schoolId: school.id,
        name: account.name,
        email: account.email,
        passwordHash: await demoAccountHash(account, safe),
        role: account.role,
        status: "active",
        emailVerifiedAt: new Date().toISOString(),
      }).returning({ id: teachers.id, role: teachers.role });
    } else if (row.role !== account.role) {
      await db.update(teachers).set({ role: account.role }).where(eq(teachers.id, row.id));
    }
    teacherIdByEmail.set(account.email, row.id);
  }

  // 3. Classes: the ones the demo students sit in. The production demo also gets one class
  //    per grade, so the demo teacher can open every class's lessons (a teacher only sees
  //    the grades of the classes they are assigned to).
  const classNames = Array.from(new Set([
    ...seedStudents.map((s) => s.className),
    ...(safe ? DEMO_GRADES.map((grade) => `${grade}A`) : []),
  ]));
  const existingClasses = await db
    .select({ id: classes.id, name: classes.name })
    .from(classes)
    .where(eq(classes.schoolId, school.id));
  const classByName = new Map(existingClasses.map((row) => [row.name, row.id]));
  const missingClasses = classNames.filter((name) => !classByName.has(name));
  if (missingClasses.length) {
    const inserted = await db
      .insert(classes)
      .values(missingClasses.map((name) => ({
        schoolId: school.id,
        grade: Number.parseInt(name, 10),
        section: name.replace(/^\d+/, ""),
        name,
      })))
      .returning({ id: classes.id, name: classes.name });
    for (const row of inserted) classByName.set(row.name, row.id);
  }
  const demoTeacherId = teacherIdByEmail.get(DEMO_TEACHER.email)!;
  await db.insert(teacherClasses)
    .values(classNames.map((name) => ({ teacherId: demoTeacherId, classId: classByName.get(name)! })))
    .onConflictDoNothing();

  // 4. Students (password hashed; plaintext demo code never persisted)
  const [studentCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(students).where(eq(students.schoolId, school.id));
  if (Number(studentCountRow?.count ?? 0) === 0) {
    const rows = await Promise.all(
      seedStudents.map(async (student) => ({
        schoolId: school.id,
        classId: classByName.get(student.className) ?? null,
        className: student.className,
        rollNo: student.rollNo,
        name: student.name,
        passwordHash: safe ? UNUSABLE_STUDENT_HASH : await hashPassword(student.accessCode),
      })),
    );
    await db.insert(students).values(rows).onConflictDoNothing();
  }

  // 5. Demo runs
  const [runCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(runs).innerJoin(students, eq(students.id, runs.studentId)).where(eq(students.schoolId, school.id));
  if (Number(runCountRow?.count ?? 0) === 0) {
    const studentRows = await db
      .select({ id: students.id, rollNo: students.rollNo })
      .from(students)
      .where(eq(students.schoolId, school.id))
      .orderBy(asc(students.id));
    const byRoll = new Map(studentRows.map((s) => [s.rollNo, s]));
    const values = seedRuns.flatMap((run) => {
      const student = byRoll.get(run.rollNo);
      if (!student) return [];
      return [
        {
          studentId: student.id,
          moduleId: run.moduleId,
          moduleTitle: "Who’s Really Behind the Screen?",
          rank: run.rank,
          leaks: run.leaks,
          drill: run.drill,
          recall: run.recall,
          path: run.path,
          durationSeconds: run.durationSeconds,
          completedAt: "2026-07-20 10:30:00",
        },
      ];
    });
    if (values.length) {
      await db.insert(runs).values(values).onConflictDoNothing();
    }
  }
}

/** Unscoped academy data — server-internal use only (e.g. Suraksha Guide). */
export async function getAcademyData(): Promise<{
  students: SafeStudent[];
  runs: (typeof runs.$inferSelect)[];
}> {
  await ensureAcademySeeded();
  const db = getDb();
  const [studentRows, runRows] = await Promise.all([
    db
      .select(safeStudentColumns)
      .from(students)
      .orderBy(asc(students.className), asc(students.rollNo)),
    db.select().from(runs).orderBy(asc(runs.studentId), asc(runs.completedAt)),
  ]);
  return { students: studentRows, runs: runRows };
}

/** Roster + runs limited to a specific set of student ids (teacher scope). */
export async function getScopedAcademyData(studentIds: number[]): Promise<{
  students: SafeStudent[];
  runs: (typeof runs.$inferSelect)[];
}> {
  await ensureAcademySeeded();
  if (studentIds.length === 0) return { students: [], runs: [] };
  const db = getDb();
  const [studentRows, runRows] = await Promise.all([
    inChunks(studentIds, (chunk) =>
      db.select(safeStudentColumns).from(students).where(inArray(students.id, chunk)),
    ),
    inChunks(studentIds, (chunk) =>
      db.select().from(runs).where(inArray(runs.studentId, chunk)),
    ),
  ]);
  // Chunks are fetched separately, so restore the global order here
  // (plain comparison matches SQLite's default BINARY collation).
  const cmp = <T extends string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);
  studentRows.sort((a, b) => cmp(a.className, b.className) || cmp(a.rollNo, b.rollNo));
  runRows.sort((a, b) => cmp(a.studentId, b.studentId) || cmp(a.completedAt, b.completedAt));
  return { students: studentRows, runs: runRows };
}

export async function getStudentWithRuns(id: number) {
  await ensureAcademySeeded();
  const db = getDb();
  const [student] = await db
    .select(safeStudentColumns)
    .from(students)
    .where(eq(students.id, id))
    .limit(1);
  if (!student) return null;
  const studentRuns = await db
    .select()
    .from(runs)
    .where(eq(runs.studentId, id))
    .orderBy(asc(runs.completedAt));
  return { student, runs: studentRuns };
}

export async function saveModuleRun(input: {
  studentId: number;
  moduleId: string;
  moduleTitle: string;
  rank: string;
  leaks: number;
  drill: number;
  recall: number;
  path: string;
  durationSeconds: number;
}) {
  await ensureAcademySeeded();
  const db = getDb();
  const [student] = await db
    .select({ id: students.id })
    .from(students)
    .where(eq(students.id, input.studentId))
    .limit(1);
  if (!student) return null;

  const [run] = await db
    .insert(runs)
    .values(input)
    .onConflictDoUpdate({
      target: [runs.studentId, runs.moduleId],
      set: {
        moduleTitle: input.moduleTitle,
        rank: input.rank,
        leaks: input.leaks,
        drill: input.drill,
        recall: input.recall,
        path: input.path,
        durationSeconds: input.durationSeconds,
        completedAt: sql`CURRENT_TIMESTAMP`,
      },
    })
    .returning();
  return run;
}
