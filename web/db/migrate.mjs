// Applies pending SQL migrations from db/migrations in filename order.
//
// Wale keeps its schema as plain .sql files instead of pulling in a migration
// framework. Each file runs once, inside its own transaction, and is recorded
// by filename and SHA-256 in `schema_migrations` so later runs skip it. Render runs
// this before every start (see render.yaml); locally run `npm run db:migrate`.
//
// New migrations should use a UTC timestamp prefix (`make migration NAME=...`)
// so parallel git worktrees never collide on sequential numbers:
//   db/migrations/20261206153000_add_feature.sql -> applied, recorded
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "migrations",
);
const MIGRATION_FILE_EXTENSION = ".sql";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set; cannot run migrations.");
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });

try {
  await sql`
    create table if not exists schema_migrations (
      name       text primary key,
      applied_at timestamptz not null default now()
    )
  `;

  await sql`alter table schema_migrations add column if not exists sha256 text`;
  const applied = new Map(
    (await sql`select name, sha256 from schema_migrations`).map(
      ({ name, sha256 }) => [name, sha256],
    ),
  );
  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((name) => name.endsWith(MIGRATION_FILE_EXTENSION))
    .sort();

  // Verify the entire history before applying any pending SQL. Keep the exact
  // text we hashed so it is also the text we execute.
  const migrations = new Map();
  for (const name of files) {
    const body = await fs.readFile(path.join(MIGRATIONS_DIR, name), "utf-8");
    const sha256 = createHash("sha256").update(body).digest("hex");
    migrations.set(name, { body, sha256 });
  }
  for (const [name, checksum] of applied) {
    const migration = migrations.get(name);
    if (!migration || (checksum !== null && checksum !== migration.sha256)) {
      throw new Error(
        `Applied migration ${name} is ${migration ? "modified" : "missing"}. ` +
          "Restore the original file and use a new migration for changes.",
      );
    }
  }

  for (const [name, { body, sha256 }] of migrations) {
    if (applied.has(name)) {
      // Pre-checksum databases can only baseline the files present on upgrade.
      if (applied.get(name) === null) {
        await sql`update schema_migrations set sha256 = ${sha256} where name = ${name}`;
      }
      continue;
    }

    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into schema_migrations (name, sha256) values (${name}, ${sha256})`;
    });
    console.log(`Applied migration ${name}`);
  }

  console.log("Database schema is up to date.");
} finally {
  await sql.end();
}
