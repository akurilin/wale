import { getSql } from "../../lib/db/client";
import { E2E_WORKSPACE, IS_CI } from "./env";

export const TEST_DATABASE = "wale_test";

// Check the actual connection before fixtures can reset any data.
export async function assertTestDatabase() {
  const sql = getSql();
  const [row] = await sql`
    select current_database() as name, current_schema() as schema
  `;
  if (row.name !== TEST_DATABASE) {
    throw new Error("Expected wale_test database.");
  }
  if (!row.schema) {
    throw new Error(
      "Active Postgres schema does not exist. Run `make wt-init` to provision this worktree.",
    );
  }
  if (
    E2E_WORKSPACE.isLinkedWorktree &&
    !IS_CI &&
    row.schema !== E2E_WORKSPACE.worktreeSchema
  ) {
    throw new Error(
      `Expected Postgres schema "${E2E_WORKSPACE.worktreeSchema}" for this worktree, got "${row.schema}". Run \`make wt-init\` first.`,
    );
  }
}
