import { connectStorage, migrateStorage } from "../apps/api/src/postgres-store.js";
import { CredentialStore } from "../apps/api/src/security/credential-store.js";
import { promises as fs } from "node:fs";
import path from "node:path";

async function main() {
  const [command,source,...rest]=process.argv.slice(2);
  if (rest.length || !(command==="init" && !source || command==="import" && source && path.isAbsolute(source))) {
    throw new Error("Expected init or import /absolute/path/to/offline/.data");
  }
  const url=process.env.AI_REVIEW_DATABASE_URL;
  if (!url || !process.env.CREDENTIAL_ENCRYPTION_KEY?.trim()) throw new Error("Set AI_REVIEW_DATABASE_URL and CREDENTIAL_ENCRYPTION_KEY");
  if(source){
    if(!(await fs.lstat(source)).isDirectory()) throw new Error("Not a directory");
    await new CredentialStore(source).verifyEncryptionKey();
  }
  const client=await connectStorage(url);
  try {
    await migrateStorage(client,source);
    console.log("PostgreSQL schema v1 ready. Source files unchanged.");
  } finally { await client.end(); }
}
main().catch(()=>{console.error("Database setup failed. Verify arguments, empty import target, key, source and database access.");process.exitCode=1});
