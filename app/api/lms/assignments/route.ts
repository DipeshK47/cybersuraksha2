import { desc, inArray } from "drizzle-orm";
import { getDb } from "../../../../db";
import { assignments, classes, students } from "../../../../db/schema";
import { assignmentCounts } from "../../../../db/lms";
import { assignmentChapters } from "../../../data/module-registry";
import { requireTeacher, scopedClassIdsQuery } from "../../../lib/auth";
import { teacherContent } from "../../../lib/content-access";
import { permittedModuleGrades } from "../../../lib/content-policy";
import { saveAssignment } from "../../../lib/save-assignment";

export async function GET(request: Request) {
  const auth = await requireTeacher(request); if (auth instanceof Response) return auth;
  const db = getDb();
  const availableClasses = await db.select().from(classes).where(inArray(classes.id, scopedClassIdsQuery(auth)));
  const rows = await db.select().from(assignments).where(inArray(assignments.classId, scopedClassIdsQuery(auth))).orderBy(desc(assignments.createdAt));
  const result = await assignmentCounts(rows);
  const roster = await db.select({ id: students.id, name: students.name, rollNo: students.rollNo, className: students.className, classId: students.classId }).from(students).where(inArray(students.classId, scopedClassIdsQuery(auth)));
  const access = await teacherContent(auth);
  return Response.json({ assignments: result, classes: availableClasses.filter(c => access.grades.includes(c.grade)), modules: assignmentChapters.map(module => ({ ...module, grades: permittedModuleGrades(access, module) })).filter(module => module.grades.length > 0), students: roster, schoolName: access.schoolName, teacherId: auth.id, role: auth.role, serverNow: Date.now() });
}

export async function POST(request: Request) {
  return saveAssignment(request);
}
