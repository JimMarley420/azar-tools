import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { classify, validSignature, handle } from "./worker.mjs";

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
