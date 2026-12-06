import { getSql } from "../../lib/db/client";

export const TEST_DATABASE = "wale_test";

// Check the actual connection before fixtures can reset any data.
export async function assertTestDatabase() {
  const sql = getSql();
  const [row] = await sql`select current_database() as name`;
  if (row.name !== TEST_DATABASE) throw new Error("Expected wale_test database.");
}
