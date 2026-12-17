import { Client } from "pg";
import { promises as fs } from "node:fs";
import path from "node:path";

export const documents = ["projects.json", "users.json", "project-members.json", "credentials.json", "sessions.json", "audit-logs.json"] as const;
const bindings = new Map<string, Client>();

// Store instances cache snapshots, so serialize ownership across processes too.
// Connection loss must never silently fall back to stale local JSON.
export async function connectStorage(url: string) {
  const client = new Client({connectionString:url,connectionTimeoutMillis:10_000});
  client.on("error", () => console.error("PostgreSQL storage disconnected"));
  await client.connect();
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(124637, 1001) AS acquired");
    if (!lock.rows[0].acquired) throw new Error("Database already has an active review server or migration");
    return client;
  } catch (error) {
    await client.end();
    throw error;
  }
}

export async function migrateStorage(client: Client, source?: string) {
  await client.query("BEGIN");
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS review_schema(version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS review_documents(name text PRIMARY KEY, body jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO review_schema(version) VALUES(1) ON CONFLICT DO NOTHING`);
    await verifyVersion(client);
    if (source) {
      const existing = await client.query("SELECT 1 FROM review_documents LIMIT 1");
      if (existing.rowCount) throw new Error("Import requires an empty destination");
      let count = 0;
      for (const name of documents) {
        const file = path.join(source,name);
        const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (!stat) continue;
        if (!stat.isFile()) throw new Error("Expected a regular store file");
        const raw = await fs.readFile(file,"utf8");
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid store document");
        await client.query("INSERT INTO review_documents(name, body) VALUES ($1,$2::jsonb)",[name,raw]);
        count++;
      }
      if (!count) throw new Error("No store documents in import directory");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function verifyVersion(client: Client) {
  const result = await client.query("SELECT max(version) AS version FROM review_schema");
  if (result.rows[0].version !== 1) throw new Error("Unsupported review database version");
}

export async function bindDatabase(url: string, dir: string) {
  const client = await connectStorage(url);
  try {
    await verifyVersion(client);
    // A disconnected process must not continue authorizing from its cached state
    // after PostgreSQL releases the single-writer session lock.
    client.once("error", () => process.exit(1));
    const paths = documents.map(name=>path.resolve(dir,name));
    for (const file of paths) bindings.set(file,client);
    return async () => {
      for(const file of paths) bindings.delete(file);
      await client.end();
    };
  } catch (error) {
    await client.end();
    throw error;
  }
}

export async function readDocument(file: string): Promise<string> {
  const client = bindings.get(path.resolve(file));
  if (!client) return fs.readFile(file, "utf8");
  const result = await client.query("SELECT body::text AS body FROM review_documents WHERE name=$1",[path.basename(file)]);
  if (!result.rowCount) throw Object.assign(new Error("No document yet"),{code:"ENOENT"});
  return result.rows[0].body;
}

export async function writeDatabaseDocument(file: string, raw: string): Promise<boolean> {
  const client = bindings.get(path.resolve(file));
  if (!client) return false;
  await client.query(`INSERT INTO review_documents(name,body) VALUES ($1,$2::jsonb)
    ON CONFLICT(name) DO UPDATE SET body=EXCLUDED.body,updated_at=now()`,[path.basename(file),raw]);
  return true;
}
