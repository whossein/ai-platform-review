#!/usr/bin/env node
// Cold recovery drill. Run after npm run build. All services and data are disposable.
import { randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";


const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "dist/server.cjs");
if (!existsSync(server)) throw Error("Run npm run build first");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = (res, body, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
async function listen(handler) {
  const s = http.createServer(handler);
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  return s;
}
let llmCalls = 0;
const llm = await listen((req, res) => {
  req.resume();
  req.on("end", async () => {
    llmCalls++;
    await sleep(80);
    send(res, { id: "mock", model: "mock", choices: [{ message: { role: "assistant",
      content: JSON.stringify({ issues: [{ title: "Synthetic SQL injection", description: "Synthetic finding",
        severity: "high", confidence: 0.9, reason: "test", suggestion: "parameterize",
        file: "src/db.ts", line: 1, category: "security" }], confidence: 0.9, summary: "test" })
    }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } });
  });
});
const source = "export const query = (id: string) => 'SELECT ' + id;\n";
let authenticated = 0;
const git = await listen((req, res) => {
  if(req.headers["private-token"] === "synthetic-token") authenticated++;
  const p = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (p.endsWith("/merge_requests/7")) return send(res, { iid: 7, title: "Synthetic", source_branch: "feature", target_branch: "main", state: "opened" });
  if (p.endsWith("/merge_requests/7/diffs")) return send(res, [{ old_path: "src/db.ts", new_path: "src/db.ts", new_file: true, diff: "@@ -0,0 +1 @@\n+" + source }]);
  if (p.endsWith("/repository/tree")) return send(res, [{ type: "blob", path: "src/db.ts", id: "blob" }]);
  if (p.endsWith("/raw")) { res.writeHead(200, { "content-type": "text/plain" }); return res.end(source); }
  if (p.includes("/repository/commits/")) return send(res, { id: "a".repeat(40) });
  if (p.endsWith("/repository/branches")) return send(res, [{ name: "main" }]);
  if (p === "/api/v4/projects/team/app") return send(res, { default_branch: "main" });
  return send(res, {}, 404);
});
const portProbe = await listen((_req, res) => res.end());
const port = portProbe.address().port;
await new Promise(r => portProbe.close(r));
const base = `http://127.0.0.1:${port}`;
const gl = `http://127.0.0.1:${git.address().port}`;
const env = { AI_REVIEW_LLM_PROVIDER: "custom", AI_REVIEW_LLM_BASE_URL: `http://127.0.0.1:${llm.address().port}/v1`, AI_REVIEW_LLM_API_KEY: "synthetic" };
const cwd = mkdtempSync(path.join(os.tmpdir(), "team-load-"));

import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8"}).trim();
const names=[];
const volumes=[];
const unique="p1ops-"+Date.now();
let child;
async function start(dir) {
 child=spawn(process.execPath,["--require",path.join(root,"scripts/e2e-isolation.cjs"),server,"--port",String(port)],{
 cwd:dir,env:{PATH:process.env.PATH,NODE_ENV:"production",GITLAB_BASE_URL:gl,AI_REVIEW_LLM_ALLOWED_ORIGINS:env.AI_REVIEW_LLM_BASE_URL,CREDENTIAL_ENCRYPTION_KEY:key,...(dburl?{AI_REVIEW_DATABASE_URL:dburl}:{})},stdio:"ignore"});
 for(let i=0;i<150;i++){try{if((await fetch(base+"/api/health")).ok)return;}catch{} await sleep(100);}
 throw Error("startup failed");
}
async function stop(){if(child && child.exitCode===null && child.signalCode===null){const done=new Promise(r=>child.once("exit",r));child.kill();await done;child=null;}}
async function api(method,url,body,token){
 const r=await fetch(base+url,{method,headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:r.status,body:await r.json().catch(()=>({}))};
}
const key=process.env.CREDENTIAL_ENCRYPTION_KEY=randomBytes(32).toString("hex");
process.env.AI_REVIEW_BACKUP_KEY=randomBytes(32).toString("hex");
let dburl;
const pg=process.argv[2]==="postgres";
const target=mkdtempSync(path.join(os.tmpdir(),"p1ops-target-"));
try {
 if(pg){
  const pw=randomBytes(24).toString("hex");
  const id=docker("run","-d","--name",unique,"-e","POSTGRES_PASSWORD="+pw,"-p","127.0.0.1::5432","postgres:16-alpine");names.push(id);
  for(let i=0;i<60;i++){try{docker("exec",id,"pg_isready","-h","127.0.0.1","-U","postgres");break;}catch{} await sleep(300);}
  dburl="postgres://postgres:"+pw+"@"+docker("port",id,"5432/tcp")+"/postgres";
  execFileSync(process.execPath,["--import","tsx","scripts/migrate-storage.ts","init"],{cwd:root,env:{PATH:process.env.PATH,CREDENTIAL_ENCRYPTION_KEY:key,AI_REVIEW_DATABASE_URL:dburl}});
 }
 await start(cwd);
 const password="SyntheticPass123!";
 assert.equal((await api("POST","/api/auth/setup",{name:"Admin",email:"admin@example.test",password,passwordConfirmation:password})).status,201);
 let token=(await api("POST","/api/auth/login",{email:"admin@example.test",password})).body.token;
 assert.ok(token);
 assert.equal((await api("POST","/api/me/git-credentials/gitlab",{token:"synthetic-token"},token)).status,200);
 const mr=gl+"/team/app/-/merge_requests/7";
 const review=await api("POST","/api/review",{diff:mr,env},token);
 assert.equal(review.status,200);
 const project=review.body.project.id;
 const user=await api("POST","/api/users",{name:"Member",email:"member@example.test",password,role:"MEMBER"},token);
 assert.equal(user.status,201);
 const members="/api/projects/"+project+"/members";
 assert.equal((await api("POST",members,{userId:user.body.user.id,projectRole:"REVIEWER"},token)).status,201);
 const reportPath="/api/projects/"+project+"/reviews/"+review.body.execution.reviewId;
 const original=await api("GET",reportPath,undefined,token);
 assert.equal(original.status,200);
 assert.ok(original.body.findings.length);
 assert.equal((await api("POST","/api/review-jobs",{mrUrl:mr},token)).status,202);
 let jobs;
 for(let i=0;i<150;i++){jobs=(await api("GET","/api/review-jobs",undefined,token)).body.jobs;if(jobs?.[0]?.status==="completed")break;await sleep(100);}
 assert.equal(jobs?.[0]?.status,"completed");
 await stop();
 const t=Date.now();
 if(pg){
  const id=names[0];
  const dump=execFileSync("docker",["exec",id,"pg_dump","-U","postgres","-Fc","postgres"]);
  docker("exec",id,"createdb","-U","postgres","recovered");
  execFileSync("docker",["exec","-i",id,"pg_restore","-U","postgres","--exit-on-error","-d","recovered"],{input:dump});
  dburl=dburl.replace(/\/postgres$/,"/recovered");
 }
 {
  const a=unique+"-src",b=unique+"-dst";
  docker("volume","create",a);volumes.push(a);
  docker("run","--rm","-v",a+":/dest","--mount","type=bind,src="+cwd+"/.data,dst=/input,readonly","node:22-alpine","cp","-a","/input/.","/dest/");
  const archive=path.join(target,"backup.enc");
  execFileSync("bash",[path.join(root,"scripts/compose-recovery.sh"),"backup",a,archive]);
  execFileSync("bash",[path.join(root,"scripts/compose-recovery.sh"),"restore",archive,b]);volumes.push(b);
  docker("run","--rm","-v",b+":/input:ro","--mount","type=bind,src="+target+",dst=/dest","node:22-alpine","cp","-a","/input","/dest/.data");
 }
 await start(target);
 token=(await api("POST","/api/auth/login",{email:"admin@example.test",password})).body.token;assert.ok(token);
 assert.equal((await api("GET","/api/me/git-credentials",undefined,token)).body.credentials.filter(c=>c.provider==="gitlab").length,1);
 assert.equal((await api("GET","/api/review-jobs",undefined,token)).body.jobs[0].id,jobs[0].id);
 const member=(await api("POST","/api/auth/login",{email:"member@example.test",password})).body.token;
 assert.ok(member);
 const recovered=await api("GET",reportPath,undefined,member);
 assert.equal(recovered.status,200);
 assert.deepEqual(recovered.body,original.body);
 authenticated=0;
 // A new review uses the restored GitLab credential.
 const again=await api("POST","/api/review",{diff:mr,projectId:project,env},token);assert.equal(again.status,200);
 assert.ok(authenticated>0,"restored credential must authenticate a provider request");
 console.log("PASS",pg?"postgres":"file","restore ms",Date.now()-t);
} finally {
 await stop(); for(const n of names) docker("rm","-fv",n);
 for(const v of volumes) docker("volume","rm",v);
 rmSync(cwd,{recursive:true,force:true});rmSync(target,{recursive:true,force:true});llm.closeAllConnections();git.closeAllConnections();llm.close();git.close();
}
