import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { bindDatabase, connectStorage, migrateStorage } from "../apps/api/src/postgres-store.js";
import { SecurityContext } from "../apps/api/src/security/security-context.js";
import { ProjectStore } from "../apps/api/src/project-store.js";

const docker = (...args:string[]) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const root = await mkdtemp(path.join(tmpdir(),"review-pg-lab-"));
const password=randomBytes(24).toString("hex");
process.env.CREDENTIAL_ENCRYPTION_KEY=randomBytes(32).toString("hex");
const container=docker("run","--rm","-d","-e","POSTGRES_PASSWORD="+password,"-p","127.0.0.1::5432","--tmpfs","/var/lib/postgresql/data","postgres:16-alpine");
try {
  const url="postgres://postgres:"+password+"@"+docker("port",container,"5432/tcp")+"/postgres";
  for(let n=0;n<60;n++){
    try { docker("exec",container,"pg_isready","-h","127.0.0.1","-U","postgres"); break; }
    catch { await new Promise(r=>setTimeout(r,300)); }
  }
  const src=path.join(root,"source");
  const target=path.join(root,"target");
  const file=new SecurityContext(src);
  const user=await file.userStore.setupFirstAdmin({name:"Pilot",email:"pilot@example.test",password:"Testonly123!"});
  await file.credentialStore.setCredential(user.id,"gitlab","test-only");
  const project=await new ProjectStore(src).createProject({repositoryUrl:"https://gitlab.com/demo/app"});
  const original=await readFile(path.join(src,"projects.json"),"utf8");
  const c=await connectStorage(url);
  try {
    await migrateStorage(c);
    await assert.rejects(connectStorage(url),/active review/);
    await writeFile(path.join(src,"audit-logs.json"),"broken");
    await assert.rejects(migrateStorage(c,src));
    assert.equal((await c.query("SELECT * FROM review_documents")).rowCount,0);
    await writeFile(path.join(src,"audit-logs.json"),'{"logs":[]}');
    await migrateStorage(c,src);
    await assert.rejects(migrateStorage(c,src),/empty destination/);
  } finally {await c.end();}
  const close=await bindDatabase(url,target);
  try {
    const db=new SecurityContext(target);
    await db.credentialStore.verifyEncryptionKey();
    assert.equal(await db.credentialStore.getDecryptedToken(user.id,"gitlab"),"test-only");
    assert.equal((await db.userStore.getUserById(user.id))?.name,"Pilot");
    await new ProjectStore(target).updateProject(project.id,{name:"Migrated"});
    assert.deepEqual(await readdir(target),[]);
  } finally {await close();}
  const reopen=await bindDatabase(url,target);
  try {
    assert.equal((await new ProjectStore(target).getProject(project.id))?.project.name,"Migrated");
    assert.equal(await readFile(path.join(src,"projects.json"),"utf8"),original);
  } finally {await reopen();}
  console.log("PASS migration, rollback, exclusive ownership, credential decryption, restart, source intact");
} finally {
  docker("stop","-t","2",container);
  await rm(root,{recursive:true,force:true});
}
