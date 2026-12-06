import { env } from "cloudflare:workers";
import baseline from "../drizzle/0000_baseline.sql?raw";
import studentSessions from "../drizzle/0001_student_sessions.sql?raw";
import assessment from "../drizzle/0002_keen_zaladane.sql?raw";
import lms from "../drizzle/0003_aspiring_hiroim.sql?raw";
import schoolLms from "../drizzle/0004_icy_toro.sql?raw";
import ownerDashboard from "../drizzle/0005_owner_dashboard.sql?raw";
import ownerCapacity from "../drizzle/0006_owner_capacity.sql?raw";
import ownerAuthenticator from "../drizzle/0007_owner_authenticator.sql?raw";
import schoolAccountActivation from "../drizzle/0008_school_account_activation.sql?raw";
import schoolDeliveryStatus from "../drizzle/0009_school_delivery_status.sql?raw";
import demoSchools from "../drizzle/0010_demo_schools.sql?raw";
import ownerAccounts from "../drizzle/0011_owner_accounts.sql?raw";
import ownerManagementPermission from "../drizzle/0012_owner_management_permission.sql?raw";
import { playableModules } from "../app/data/module-registry";
import { defaultSchoolGrades, schoolSubjects } from "../app/lib/content-policy";

/**
 * In-app D1 migrator.
 *
 * Cloudflare Workers cannot read migration files from disk at runtime, so the
 * generated SQL is bundled as a string and applied here. Applied migrations
 * are tracked in `_migrations`; each migration runs once, atomically, inside a
 * D1 batch (transaction). DDL is made idempotent so concurrent cold-start
 * isolates cannot collide on first boot.
 *
 * To add a migration: generate it with `drizzle-kit generate`, import the new
 * `.sql?raw` file, and append `{ tag, sql }` to MIGRATIONS in order.
 */
const MIGRATIONS: Array<{ tag: string; sql: string }> = [
  { tag: "0000_baseline", sql: baseline },
  { tag: "0001_student_sessions", sql: studentSessions },
  // assessment, progress rollups, report cards and guardians
  { tag: "0002_keen_zaladane", sql: assessment },
  { tag: "0003_aspiring_hiroim", sql: lms },
  { tag: "0004_icy_toro", sql: schoolLms },
  { tag: "0005_owner_dashboard", sql: ownerDashboard },
  { tag: "0006_owner_capacity", sql: ownerCapacity },
  { tag: "0007_owner_authenticator", sql: ownerAuthenticator },
  { tag: "0008_school_account_activation", sql: schoolAccountActivation },
  { tag: "0009_school_delivery_status", sql: schoolDeliveryStatus },
  { tag: "0010_demo_schools", sql: demoSchools },
  { tag: "0011_owner_accounts", sql: ownerAccounts },
  { tag: "0012_owner_management_permission", sql: ownerManagementPermission },
];

let migrationPromise: Promise<void> | null = null;

/** Idempotent, memoized per isolate. Safe to call on every request. */
export function ensureMigrated(): Promise<void> {
  migrationPromise ??= runMigrations().catch((error) => {
    // Reset so a transient failure can be retried on the next request.
    migrationPromise = null;
    throw error;
  });
  return migrationPromise;
}

function makeIdempotent(statement: string): string {
  return statement
    .replace(/^CREATE TABLE /i, "CREATE TABLE IF NOT EXISTS ")
    .replace(/^CREATE UNIQUE INDEX /i, "CREATE UNIQUE INDEX IF NOT EXISTS ")
    .replace(/^CREATE INDEX /i, "CREATE INDEX IF NOT EXISTS ");
}

async function runMigrations(): Promise<void> {
  const db = env.DB;
  if (!db) throw new Error("D1 binding `DB` is unavailable for migration.");

  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS _migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    )
    .run();

  const appliedRows = await db.prepare("SELECT tag FROM _migrations").all();
  const applied = new Set(
    ((appliedRows.results ?? []) as Array<{ tag: string }>).map(
      (row) => row.tag,
    ),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.tag)) continue;
    const statements = migration.sql
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .filter(Boolean)
      .map(makeIdempotent);

    const batch = statements.map((statement) => db.prepare(statement));
    if (migration.tag === "0005_owner_dashboard") {
      batch.push(db.prepare(`
        WITH catalog AS (
          SELECT json_extract(module.value, '$.id') AS id, json_extract(module.value, '$.strand') AS strand, grades.value AS grade
          FROM json_each(?) AS module JOIN json_each(module.value, '$.grades') AS grades
        ), existing AS (
          SELECT schools.id,
            (SELECT json_group_array(value) FROM json_each(?) WHERE settings.grades IS NULL
              OR value IN (SELECT value FROM json_each(settings.grades))) AS grades,
            COALESCE(settings.subjects, ?) AS subjects
          FROM schools LEFT JOIN school_settings AS settings ON settings.school_id = schools.id
        )
        INSERT OR IGNORE INTO school_access (school_id, status, grades, subjects, module_grants)
        SELECT existing.id, 'active', existing.grades, existing.subjects, (
          SELECT json_group_object(g.value, json((
            SELECT json_group_array(id) FROM catalog
            WHERE catalog.grade = g.value AND strand IN (SELECT value FROM json_each(existing.subjects))
          ))) FROM json_each(existing.grades) AS g
        ) FROM existing
        WHERE NOT EXISTS (SELECT 1 FROM _migrations WHERE tag = '0005_owner_dashboard')
      `).bind(JSON.stringify(playableModules), JSON.stringify(defaultSchoolGrades), JSON.stringify(schoolSubjects)));
    }
    batch.push(
      db
        .prepare("INSERT OR IGNORE INTO _migrations (tag) VALUES (?)")
        .bind(migration.tag),
    );
    try {
      await db.batch(batch);
    } catch (error) {
      // Another isolate can commit an ALTER TABLE after this isolate reads the migration list.
      const committed = await db.prepare("SELECT tag FROM _migrations WHERE tag = ?").bind(migration.tag).first();
      if (!committed) throw error;
    }
  }
}
