import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { classify, validSignature, handle, policyCandidate, PolicyReruns } from "./worker.mjs";

const available = ["type: bug", "type: feature", "type: documentation", "type: security", "area: windows", "area: chromium", "area: server", "area: updates", "area: ui", "priority: high", "update: required"];

test("classify multi-component PR and preserve manual policy", () => {
  const issue = {title:"fix: reconnect",pull_request:{},labels:[{name:"update: required"},{name:"priority: high"}]};
  assert.deepEqual(classify(issue, ["azarSkip.UI/azarSkip.UI/Core/GuestSessionClient.cs","extension/session-client.js","server/v2/server.cjs"], available),
    ["area: chromium","area: server","area: windows","type: bug","type: security"]);
  assert.deepEqual(classify({...issue,labels:[{name:"type: feature"},{name:"area: windows"}]}, ["azarSkip.UI/azarSkip.UI/Core/AuthenticatedUpdates.cs"], available), ["area: updates","type: security"]);
  assert.deepEqual(classify(issue, ["README.md"], []), []);
});

test("issue form uses component, does not infer urgency", () => {
  assert.deepEqual(classify({title:"[Bug]: urgent problem",body:"### Component\n\nWindows\n",labels:[]}, [], available), ["area: windows","type: bug"]);
});

const env = {WEBHOOK_SECRET:"test-secret",GITHUB_TOKEN:"test-token"};
const signed = (event, payload, secret=env.WEBHOOK_SECRET) => {
  const body=JSON.stringify(payload);
  return new Request("https://worker.example/github",{method:"POST",headers:{"X-GitHub-Event":event,"X-Hub-Signature-256":"sha256="+createHmac("sha256",secret).update(body).digest("hex")},body});
};

test("reject forged webhook and unrelated repository before GitHub access", async () => {
  assert.equal((await handle(signed("pull_request",{}, "wrong"),env)).status,401);
  assert.equal((await handle(signed("pull_request",{repository:{full_name:"other/repo"},action:"opened",number:1}),env)).status,200);
  const bytes=new TextEncoder().encode("body");
  const sig="sha256="+createHmac("sha256",env.WEBHOOK_SECRET).update(bytes).digest("hex");
  assert.equal(await validSignature(bytes,env.WEBHOOK_SECRET,sig),true);
  assert.equal(await validSignature(new TextEncoder().encode("changed"),env.WEBHOOK_SECRET,sig),false);
});

test("signed PR webhook labels renamed paths, never writes manual labels", async t => {
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url, options)=>{
    requests.push({url,options});
    const p=new URL(url).pathname;
    if(p.endsWith("/issues/5/labels")) return Response.json([]);
    if(p.endsWith("/issues/5")) return Response.json({state:"open",title:"fix: move",labels:[],pull_request:{}});
    if(p.endsWith("/pulls/5/files")) return Response.json([{filename:"docs/moved.md",previous_filename:"azarSkip.UI/old.cs"}]);
    if(p.endsWith("/labels")) return Response.json(available.map(name=>({name})));
    throw Error("Unexpected API request");
  });
  const payload={repository:{full_name:"JimMarley420/azar-tools"},action:"opened",number:5,pull_request:{number:5,base:{repo:{full_name:"JimMarley420/azar-tools"}}}};
  const response=await handle(signed("pull_request",payload),env);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).added,["area: windows","type: bug"]);
  assert.deepEqual(JSON.parse(requests.at(-1).options.body),{labels:["area: windows","type: bug"]});
  assert.equal(requests.filter(x=>x.options.method==="POST").length,1);
});

test("untrusted comment cannot trigger labeling", async () => {
  const payload={repository:{full_name:"JimMarley420/azar-tools"},action:"created",sender:{login:"other",type:"User"},comment:{body:"/label-this",user:{login:"other"},author_association:"CONTRIBUTOR"},issue:{number:5}};
  assert.equal(await (await handle(signed("issue_comment",payload),env)).text(),"Ignored");
});

const sha = "a".repeat(40);
const wid = "11111111-1111-4111-8111-111111111111";
const jid = "22222222-2222-4222-8222-222222222222";
const pid = "33333333-3333-4333-8333-333333333333";
const newWid = "44444444-4444-4444-8444-444444444444";
const delivery = "55555555-5555-4555-8555-555555555555";
const repo = {full_name:"JimMarley420/azar-tools"};
const pr = {number:5,state:"open",head:{sha,ref:"fix/test",repo},base:{ref:"main",repo}};
const policyEnv = {...env,CIRCLECI_TOKEN:"circle-token"};

function labelRequest(action, label, overrides={}) {
  const body=JSON.stringify({repository:repo,action,number:5,pull_request:pr,label:{name:label},...overrides});
  return new Request("https://worker.example/github",{method:"POST",headers:{
    "X-GitHub-Event":"pull_request","X-GitHub-Delivery":delivery,
    "X-Hub-Signature-256":"sha256="+createHmac("sha256",env.WEBHOOK_SECRET).update(body).digest("hex")},body});
}

test("only signed same-repository open PR update-label changes enter the queue", async () => {
  const queued=[];
  const bindings={...policyEnv,POLICY_RERUNS:{idFromName:name=>name,get:id=>({fetch:async (url,options)=>{
    queued.push([id,JSON.parse(options.body)]); return Response.json({queued:true},{status:202});
  }})}};
  for (const action of ["labeled","unlabeled"]) {
    assert.equal((await handle(labelRequest(action,"update: required"),bindings)).status,202);
  }
  assert.equal(queued.length,2);
  assert.deepEqual(queued[0],[5+":"+sha,{number:5,sha,delivery}]);
  assert.equal(await (await handle(labelRequest("labeled","area: windows"),bindings)).text(),"Ignored");
  assert.equal(await (await handle(labelRequest("labeled","update: optional",{repository:{full_name:"other/repo"}}),bindings)).text(),"Ignored");
  assert.equal(await (await handle(labelRequest("unlabeled","update: required",{pull_request:{...pr,state:"closed"}}),bindings)).text(),"Ignored");
  assert.equal(await (await handle(labelRequest("labeled","update: optional",{pull_request:{...pr,head:{...pr.head,repo:{full_name:"fork/repo"}}}}),bindings)).text(),"Ignored");
  assert.equal((await handle(labelRequest("labeled","update: required"),env)).status,503);
  assert.equal(queued.length,2);
});

function mockApis(t, overrides={}) {
  const calls=[];
  const workflow={id:wid,name:"validation",pipeline_id:pid,project_slug:"gh/JimMarley420/azar-tools",status:"success",...overrides.workflow};
  const pipeline={id:pid,project_slug:workflow.project_slug,vcs:{
    origin_repository_url:"https://github.com/JimMarley420/azar-tools",target_repository_url:"https://github.com/JimMarley420/azar-tools",revision:sha,branch:"fix/test",...overrides.vcs
  },...overrides.pipeline};
  const job={id:jid,name:"validate-update-label",type:"build",project_slug:workflow.project_slug,status:"success",dependencies:[],...overrides.job};
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    calls.push({url,options});
    const path=new URL(url).pathname;
    if(path.endsWith("/pulls/5")) return Response.json(overrides.pr || pr);
    if(path.endsWith("/status")) return Response.json({sha,statuses:[{context:"ci/circleci: validate-update-label",target_url:"https://app.circleci.com/workflow/"+wid+"/job/"+jid}],...overrides.combined});
    if(path.endsWith("/workflow/"+wid)) return Response.json(workflow);
    if(path.endsWith("/pipeline/"+pid)) return Response.json(pipeline);
    if(path.endsWith("/workflow/"+wid+"/job")) return Response.json({items:[job,...(overrides.otherJobs||[])],next_page_token:null});
    if(path.endsWith("/workflow/"+wid+"/rerun")) return overrides.postFailure ? new Response("unavailable",{status:502}) : Response.json({workflow_id:newWid},{status:202});
    if(path.endsWith("/workflow/"+newWid)) return Response.json({id:newWid,status:"running"});
    throw Error("Unexpected API request "+path);
  });
  return calls;
}

test("select exactly the standalone update-policy job for the current PR head", async t=>{
  const calls=mockApis(t);
  assert.deepEqual(await policyCandidate(policyEnv,pr,sha),{workflowId:wid,jobId:jid});
  assert.equal(calls.filter(x=>x.options.method==="POST").length,0);
});

test("running workflow waits rather than triggering a pipeline", async t=>{
  mockApis(t,{workflow:{status:"running"}});
  assert.equal(await policyCandidate(policyEnv,pr,sha),null);
});

test("reject wrong revision and repository", async t=>{
  mockApis(t,{vcs:{revision:"b".repeat(40)}});
  await assert.rejects(policyCandidate(policyEnv,pr,sha),/does not match/);
});

test("reject downstream jobs and incomplete standalone policy", async t=>{
  mockApis(t,{otherJobs:[{name:"deploy",dependencies:[jid]}]});
  await assert.rejects(policyCandidate(policyEnv,pr,sha),/not an independent/);
});

function queue() {
  const data = new Map();
  let alarm = null;
  const storage={get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),
    getAlarm:async()=>alarm,setAlarm:async v=>{alarm=v;}};
  const object=new PolicyReruns({storage,blockConcurrencyWhile:fn=>fn()},policyEnv);
  const enqueue=id=>object.fetch(new Request("https://policy.internal/enqueue",{method:"POST",body:JSON.stringify({number:5,sha,delivery:id})}));
  return {enqueue, run:async()=>{alarm=null;await object.alarm();}, state:()=>data.get("state"), alarm:()=>alarm};
}

test("coalesce deliveries, submit one exact job, and wait for in-flight rerun on later change",async t=>{
  const calls=mockApis(t);
  const q=queue();
  await q.enqueue(delivery);
  assert.equal((await (await q.enqueue(delivery)).json()).duplicate,true);
  await q.enqueue("66666666-6666-4666-8666-666666666666");
  await q.run();
  const posts=calls.filter(x=>x.options.method==="POST");
  assert.equal(posts.length,1);
  assert.deepEqual(JSON.parse(posts[0].options.body),{jobs:[jid],enable_ssh:false,sparse_tree:true});
  assert.equal(q.state().inFlight,newWid);
  await q.enqueue("77777777-7777-4777-8777-777777777777");
  await q.run();
  assert.equal(calls.filter(x=>x.options.method==="POST").length,1);
  assert.ok(q.alarm());
});

test("closed or superseded PR is never rerun", async t=>{
  const calls=mockApis(t,{pr:{...pr,head:{...pr.head,sha:"b".repeat(40)}}});
  const q=queue();
  await q.enqueue(delivery);
  await q.run();
  assert.equal(q.state().dirty,false);
  assert.equal(calls.filter(x=>x.options.method==="POST").length,0);
});

test("reject unrelated repository and non-CircleCI status URL without submitting", async t=>{
  const calls=mockApis(t,{vcs:{target_repository_url:"https://github.com/other/repo"}});
  await assert.rejects(policyCandidate(policyEnv,pr,sha),/does not match/);
  assert.equal(calls.filter(x=>x.options.method==="POST").length,0);
});

test("untrusted status target never receives a CircleCI request",async t=>{
  const calls=mockApis(t,{combined:{statuses:[{context:"ci/circleci: validate-update-label",target_url:"https://evil.example/workflow/"+wid+"/job/"+jid}]}});
  await assert.rejects(policyCandidate(policyEnv,pr,sha),/Unexpected policy status URL/);
  assert.equal(calls.length,1);
  assert.ok(calls[0].url.startsWith("https://api.github.com/"));
});

test("ambiguous POST failure does not fall back or automatically resubmit",async t=>{
  const calls=mockApis(t,{postFailure:true});
  const q=queue();
  await q.enqueue(delivery);
  await q.run();
  assert.equal(q.state().submitting,true);
  assert.equal(q.state().dirty,false);
  await q.enqueue("66666666-6666-4666-8666-666666666666");
  await q.run();
  assert.equal(calls.filter(x=>x.options.method==="POST").length,1);
});

test("a later label change waits for completed rerun and uses its fresh job ID",async t=>{
  const calls=[];
  const secondJob="88888888-8888-4888-8888-888888888888";
  const finalWorkflow="99999999-9999-4999-8999-999999999999";
  const slug="gh/JimMarley420/azar-tools";
  let posted=0;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    const path=new URL(url).pathname;
    if(path.endsWith("/pulls/5")) return Response.json(pr);
    if(path.endsWith("/status")) return Response.json({sha,statuses:[{context:"ci/circleci: validate-update-label",target_url:"https://app.circleci.com/workflow/"+(posted?newWid:wid)+"/job/"+(posted?secondJob:jid)}]});
    if(path.endsWith("/pipeline/"+pid)) return Response.json({id:pid,project_slug:slug,vcs:{origin_repository_url:"https://github.com/JimMarley420/azar-tools",target_repository_url:"https://github.com/JimMarley420/azar-tools",revision:sha,branch:"fix/test"}});
    for(const [workflow,job] of [[wid,jid],[newWid,secondJob]]) {
      if(path.endsWith("/workflow/"+workflow)) return Response.json({id:workflow,name:"validation",pipeline_id:pid,project_slug:slug,status:"success"});
      if(path.endsWith("/workflow/"+workflow+"/job")) return Response.json({items:[{id:job,name:"validate-update-label",type:"build",project_slug:slug,status:"success",dependencies:[]}],next_page_token:null});
      if(path.endsWith("/workflow/"+workflow+"/rerun")) {
        calls.push([workflow,JSON.parse(options.body)]);
        posted++;
        return Response.json({workflow_id:posted===1?newWid:finalWorkflow},{status:202});
      }
    }
    throw Error("Unexpected API request "+path);
  });
  const q=queue();
  await q.enqueue(delivery);
  await q.run();
  await q.enqueue("66666666-6666-4666-8666-666666666666");
  await q.run();
  assert.equal(calls.length,1);
  await q.run();
  assert.deepEqual(calls,[[wid,{jobs:[jid],enable_ssh:false,sparse_tree:true}],[newWid,{jobs:[secondJob],enable_ssh:false,sparse_tree:true}]]);
  assert.equal(q.state().dirty,false);
});


// GitHub App API response shape observed on a real validation pipeline.
function githubAppPipeline() {
  return {vcs:null,trigger_parameters:{
    circleci:{trigger_type:"github_app",event_type:"pull_request"},
    github_app:{repo_full_name:repo.full_name,repo_url:"https://github.com/"+repo.full_name,
      branch:pr.head.ref,commit_sha:sha,pull_request_head_sha:sha},
    git:{repo_url:"https://github.com/"+repo.full_name,branch:pr.head.ref,
      ref:"refs/heads/"+pr.head.ref,checkout_sha:sha}
  }};
}

test("GitHub App pipeline with null vcs reruns exactly the failed policy job", async t=>{
  const calls=mockApis(t,{pipeline:githubAppPipeline(),workflow:{status:"failed"},job:{status:"failed"}});
  const q=queue();
  await q.enqueue(delivery);
  await q.run();
  const posts=calls.filter(x=>x.options.method==="POST");
  assert.equal(posts.length,1);
  assert.equal(posts[0].url,"https://circleci.com/api/v2/workflow/"+wid+"/rerun");
  assert.deepEqual(JSON.parse(posts[0].options.body),{jobs:[jid],enable_ssh:false,sparse_tree:true});
  assert.equal(q.state().inFlight,newWid);
});

test("GitHub App rejects incomplete or conflicting checkout evidence", async t=>{
  const mutations=[
    p=>delete p.trigger_parameters,
    p=>delete p.trigger_parameters.git,
    p=>delete p.trigger_parameters.git.checkout_sha,
    p=>p.trigger_parameters.git.checkout_sha="b".repeat(40),
    p=>p.trigger_parameters.github_app.pull_request_head_sha="b".repeat(40),
    p=>p.trigger_parameters.github_app.commit_sha="b".repeat(40),
    p=>p.trigger_parameters.github_app.repo_full_name="other/repo",
    p=>p.trigger_parameters.github_app.repo_url="https://github.com/other/repo",
    p=>p.trigger_parameters.git.repo_url="https://github.com/other/repo",
    p=>p.trigger_parameters.github_app.branch="other-branch",
    p=>p.trigger_parameters.git.branch="other-branch",
    p=>p.trigger_parameters.git.ref="refs/tags/"+pr.head.ref,
    p=>p.trigger_parameters.circleci.trigger_type="api",
    p=>p.trigger_parameters.circleci.event_type="push",
    p=>p.vcs={revision:"b".repeat(40)}
  ];
  for(const mutate of mutations) {
    const pipeline=githubAppPipeline();
    mutate(pipeline);
    const calls=mockApis(t,{pipeline});
    await assert.rejects(policyCandidate(policyEnv,pr,sha),/does not match/);
    assert.equal(calls.filter(x=>x.options.method==="POST").length,0);
    t.mock.restoreAll();
  }
});

test("reject other CircleCI project even when checkout metadata matches", async t=>{
  const calls=mockApis(t,{workflow:{project_slug:"gh/other/repo"},pipeline:githubAppPipeline()});
  await assert.rejects(policyCandidate(policyEnv,pr,sha),/Unexpected workflow/);
  assert.equal(calls.filter(x=>x.options.method==="POST").length,0);
});
