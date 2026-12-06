import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db";
import { classes, individualCustomers, schools, schoolAccess, schoolSettings } from "../../db/schema";
import { availableSchoolGrades, defaultSchoolGrades, schoolSubjects, type ContentAccess, type ModuleGrants } from "./content-policy";
import { licenseOpen } from "./access-state";
import { scopedClassIdsQuery } from "./auth";
import type { SessionTeacher } from "./session";
import type { StudentSession } from "./student-session";

type Grant = { status: string; startsAt: number | null; endsAt: number | null; grades: string; subjects: string; moduleGrants: string };

export function grantedContent(name: string, grant: Grant, now = Date.now()): ContentAccess {
  if (!licenseOpen(grant, now)) return { schoolName: name, grades: [], subjects: [], moduleGrants: {} };
  const grades: number[] = JSON.parse(grant.grades);
  return {
    schoolName: name,
    grades: grades.filter(grade => availableSchoolGrades.includes(grade)),
    subjects: JSON.parse(grant.subjects),
    moduleGrants: JSON.parse(grant.moduleGrants) as ModuleGrants,
  };
}

export async function schoolContent(schoolId: number): Promise<ContentAccess> {
  const db = getDb();
  const [row] = await db.select({ school: schools, settings: schoolSettings, grant: schoolAccess })
    .from(schools)
    .leftJoin(schoolSettings, eq(schools.id, schoolSettings.schoolId))
    .leftJoin(schoolAccess, eq(schools.id, schoolAccess.schoolId))
    .where(eq(schools.id, schoolId));
  if (!row) return { schoolName: "School", grades: [], subjects: [] };
  const { school, settings, grant } = row;
  const base = grant ? grantedContent(school.name, grant) : { schoolName: school.name, grades: defaultSchoolGrades, subjects: schoolSubjects };
  if (!settings) return base;
  const grades: number[] = JSON.parse(settings.grades);
  const subjects: string[] = JSON.parse(settings.subjects);
  return { ...base, grades: base.grades.filter(grade => grades.includes(grade)), subjects: base.subjects.filter(subject => subjects.includes(subject)) };
}

export async function studentContent(student: StudentSession["student"]): Promise<ContentAccess> {
  if (student.schoolId == null) {
    const [customer] = await getDb().select().from(individualCustomers).where(eq(individualCustomers.studentId, student.id));
    return customer ? grantedContent("Individual learner", customer) : { schoolName: "School", grades: [], subjects: [] };
  }
  const access = await schoolContent(student.schoolId);
  if (student.classId == null) return { ...access, grades: [] };
  const [classroom] = await getDb().select().from(classes).where(and(eq(classes.id, student.classId), eq(classes.schoolId, student.schoolId)));
  return { ...access, grades: classroom && access.grades.includes(classroom.grade) ? [classroom.grade] : [] };
}

export async function teacherContent(teacher: SessionTeacher) {
  const access = await schoolContent(teacher.schoolId);
  if (teacher.role === "school_admin") return access;
  const rows = await getDb().select().from(classes).where(inArray(classes.id, scopedClassIdsQuery(teacher)));
  return { ...access, grades: access.grades.filter(grade => rows.some(row => row.grade === grade)) };
}
