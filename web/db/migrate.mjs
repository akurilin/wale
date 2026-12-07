// Applies pending SQL migrations from db/migrations in filename order.
//
// Wale keeps its schema as plain .sql files instead of pulling in a migration
// framework. Each file runs once, inside its own transaction, and is recorded
// by exact filename in `schema_migrations` so later runs skip it. Render runs
// this before every start (see render.yaml); locally run `npm run db:migrate`.
//
// New migrations should use a UTC timestamp prefix (`make migration NAME=...`)
// so parallel git worktrees never collide on sequential numbers:
//   db/migrations/20261206153000_add_feature.sql -> applied, recorded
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

  const applied = new Set(
    (await sql`select name from schema_migrations`).map((row) => row.name),
  );
  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((name) => name.endsWith(MIGRATION_FILE_EXTENSION))
    .sort();

  for (const name of files) {
    if (applied.has(name)) continue;

    const body = await fs.readFile(path.join(MIGRATIONS_DIR, name), "utf-8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into schema_migrations (name) values (${name})`;
    });
    console.log(`Applied migration ${name}`);
  }

  console.log("Database schema is up to date.");
} finally {
  await sql.end();
}
