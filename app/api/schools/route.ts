import { asc, eq, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import { ensureAcademySeeded } from "../../../db/academy";
import { schoolAccess, schools } from "../../../db/schema";

export async function GET() {
  await ensureAcademySeeded();
  const rows = await getDb().select({ name: schools.name, slug: schools.slug }).from(schools).leftJoin(schoolAccess, eq(schoolAccess.schoolId, schools.id))
    .where(sql`${schoolAccess.status} IS NULL OR ${schoolAccess.status} IN ('active', 'suspended')`).orderBy(asc(schools.name));
  return Response.json({ schools: rows });
}
