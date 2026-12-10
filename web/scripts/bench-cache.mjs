// Load the same TypeScript modules and @/ paths as the app without a Next server.
import { createJiti } from "jiti";

const database = new URL(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(database.hostname)) {
  throw new Error("Cache benchmarks require local Postgres.");
}
database.pathname = "/wale_test";
process.env.DATABASE_URL = database.href;
delete process.env.FIRECRAWL_API_KEY;
delete process.env.WALE_ASSISTANT_MODEL;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { main } = await jiti.import("./cache/benchmark.ts");
await main();
