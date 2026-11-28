const REPO = "JimMarley420/azar-tools";
const API = "https://api.github.com/repos/" + REPO;
const encoder = new TextEncoder();

const areas = [
  ["windows", /^azarskip\.ui\//i, /^(Windows)$/i],
  ["chromium", /^extension\//i, /^Chromium$/i],
  ["server", /^server\//i, /^Relay$/i],
  ["ui", /(?:\.xaml$|guestSessionWindow\.xaml\.cs$|^extension\/(?:launcher|session-host|session-theme)\.)/i, /^(Interface|UI)$/i],
  ["updates", /(?:AuthenticatedUpdates\.cs$|UpdateChecker\.cs$|^tools\/(?:sign-preview|release-promotion\.test)\.cjs$|^Installer\/updates\.md$)/i, /^Installer \/ updates$/i],
  ["installer", /^Installer\//i, /^Installer \/ updates$/i],
  ["localization", /(?:SessionLanguage\.cs|session-language\.js)$/i, /^Localization$/i],
  ["ci", /^(?:\.circleci\/|\.github\/|tools\/auto-labeler\/)/i, /^CI$/i],
  ["documentation", /(?:^docs\/|\.md$)/i, /^Documentation$/i],
  ["tests", /(?:^tests\/|\/tests\/|\.test\.[cm]?js$|^\.circleci\/test_)/i, /^Tests$/i]
];
const types = {fix:"bug",feat:"feature",perf:"performance",docs:"documentation",refactor:"refactor",
  ci:"maintenance",build:"maintenance",test:"maintenance",chore:"maintenance",style:"maintenance",revert:"maintenance"};
const security = /(?:AuthenticatedUpdates\.cs$|GuestSessionClient\.cs$|^server\/v2\/server\.cjs$|^extension\/session-(?:client|content|spotify)\.js$|^tools\/(?:sign-preview\.cjs|auto-labeler\/worker\.mjs)$|^\.circleci\/(?:policy|check_pr)\.py$)/i;

export function classify(issue, paths, available) {
  const existing = new Set(issue.labels.map(l => l.name.toLowerCase()));
  const names = new Map(available.map(n => [n.toLowerCase(), n]));
  const selected = new Set();
  function add(name) {
    if (!existing.has(name) && names.has(name)) selected.add(names.get(name));
  }
  const title = issue.title || "";
  const body = issue.pull_request ? "" : issue.body || "";
  const kind = title.match(/^([a-z]+)(?:\([^)]*\))?!?: /)?.[1];
  const component = body.match(/^### Component\s*\r?\n\s*([^\r\n]+)/im)?.[1]?.trim() || "";
  for (const [area, pathRule, issueRule] of areas) {
    if (paths.some(p => pathRule.test(p)) || (!issue.pull_request && issueRule.test(component))) add("area: " + area);
  }
  if (paths.some(p => security.test(p))) add("type: security");
  if (![...existing].some(n => n.startsWith("type:") && n !== "type: security")) {
    let inferred = Object.hasOwn(types, kind) ? types[kind] : null;
    if (!inferred && !issue.pull_request) {
      if (/^\[Bug\]:/i.test(title)) inferred = "bug";
      else if (/^\[Feature\]:/i.test(title)) inferred = "feature";
    }
    if (inferred) add("type: " + inferred);
  }
  return [...selected].sort();
}

export async function validSignature(body, secret, signature) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(signature || "")) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["verify"]);
  const bytes = Uint8Array.from(signature.slice(7).match(/../g), h => parseInt(h,16));
  return crypto.subtle.verify("HMAC", key, bytes, body);
}
async function github(env, path, method="GET", body, timeout=10000) {
  const response = await fetch(API + path, {method, redirect:"manual", signal:AbortSignal.timeout(timeout), headers:{
    Authorization:"Bearer " + env.GITHUB_TOKEN, Accept:"application/vnd.github+json",
    "User-Agent":"AzarRemote-labeler", "X-GitHub-Api-Version":"2022-11-28", "Content-Type":"application/json"
  }, ...(body ? {body:JSON.stringify(body)} : {})});
  if (!response.ok) throw new Error("GitHub API failed: " + method + " " + path + " (" + response.status + ")");
  return response.json();
}
async function pages(env,path,limit) {
  const all=[];
  for(let page=1;page<=limit;page++){
    const items=await github(env,path+"?per_page=100&page="+page);
    if(!Array.isArray(items)) throw new Error("Expected list");
    all.push(...items);
    if(items.length<100) return all;
  }
  throw new Error("Pagination limit reached");
}

function authorizedNumber(event, payload) {
  if (payload.repository?.full_name !== REPO) return;
  if (event === "pull_request") {
    if (!["opened", "reopened", "synchronize", "edited"].includes(payload.action)) return;
    if (payload.pull_request?.number !== payload.number || payload.pull_request?.base?.repo?.full_name !== REPO) return;
    return payload.number;
  }
  if (event === "issues") {
    if (!["opened", "reopened", "edited"].includes(payload.action)) return;
    return payload.issue?.number;
  }
  const {action, comment, sender, issue} = payload;
  if (action === "created" && typeof comment?.body === "string" && comment.body.trim() === "/label-this" &&
      sender?.login === "JimMarley420" && sender.type === "User" && comment.user?.login === sender.login &&
      ["OWNER", "MEMBER", "COLLABORATOR"].includes(comment.author_association)) return issue?.number;
}


const JOB = "validate-update-label";
const CONTEXT = "ci/circleci: " + JOB;
const REPO_URL = "https://github.com/" + REPO;
const PROJECT_SLUG = "gh/" + REPO;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{40}$/;
const TERMINAL = new Set(["success", "failed", "error", "canceled", "unauthorized", "not_run"]);
const POLL_MS = 30000;
const WAIT_MS = 60 * 60 * 1000;

function updateLabelEvent(event, p) {
  return event === "pull_request" && ["labeled", "unlabeled"].includes(p.action) &&
    typeof p.label?.name === "string" && p.label.name.toLowerCase().startsWith("update:");
}

function validPull(pr, number, sha) {
  return pr?.number === number && pr.state === "open" && pr.base?.ref === "main" &&
    pr.base.repo?.full_name === REPO && pr.head?.repo?.full_name === REPO &&
    pr.head.sha === sha && typeof pr.head.ref === "string" && pr.head.ref !== "main";
}

async function enqueuePolicy(p, request, env) {
  const {number, pull_request: pr} = p;
  const sha = pr?.head?.sha;
  if (p.repository?.full_name !== REPO || !Number.isSafeInteger(number) || number < 1 ||
      !SHA.test(sha || "") || !validPull(pr, number, sha)) return new Response("Ignored");
  if (!env.CIRCLECI_TOKEN || !env.POLICY_RERUNS) return new Response("Policy rerun not configured", {status:503});
  const delivery = request.headers.get("X-GitHub-Delivery");
  if (!UUID.test(delivery || "")) return new Response("Invalid delivery ID", {status:400});
  const stub = env.POLICY_RERUNS.get(env.POLICY_RERUNS.idFromName(number + ":" + sha));
  return stub.fetch("https://policy.internal/enqueue", {method:"POST",
    body: JSON.stringify({number, sha, delivery})});
}

class RetryableRead extends Error {}

async function circle(env, path, body) {
  let response;
  try { response = await fetch("https://circleci.com/api/v2" + path, {
    method: body ? "POST" : "GET", redirect:"manual",
    signal: AbortSignal.timeout(3000),
    headers: {"Circle-Token":env.CIRCLECI_TOKEN, "Content-Type":"application/json", Accept:"application/json"},
    ...(body ? {body: JSON.stringify(body)} : {})
  });
  } catch (error) {
    if (!body) throw new RetryableRead("CircleCI read interrupted");
    throw error;
  }
  if (!response.ok) {
    if (!body && response.status >= 500) throw new RetryableRead("CircleCI temporarily unavailable");
    throw new Error("CircleCI request failed (" + response.status + ")");
  }
  return response.json();
}

function matchesPipelineCheckout(pipeline, pr, sha) {
  const branch = pr.head.ref;
  const repoUrl = value => value === REPO_URL || value === REPO_URL + ".git";
  // OAuth pipelines expose vcs; GitHub App pipelines can return vcs: null.
  if (pipeline.vcs != null) {
    const vcs = pipeline.vcs;
    return repoUrl(vcs.origin_repository_url) && repoUrl(vcs.target_repository_url) &&
      vcs.revision === sha && vcs.branch === branch;
  }
  const trigger = pipeline.trigger_parameters;
  const app = trigger?.github_app;
  const git = trigger?.git;
  return trigger?.circleci?.trigger_type === "github_app" &&
    trigger.circleci.event_type === "pull_request" &&
    app?.repo_full_name === REPO && repoUrl(app.repo_url) &&
    app.branch === branch && app.commit_sha === sha && app.pull_request_head_sha === sha &&
    repoUrl(git?.repo_url) && git.branch === branch &&
    git.ref === "refs/heads/" + branch && git.checkout_sha === sha;
}

// Status URLs identify candidates; only independently verified CircleCI objects authorize a rerun.
export async function policyCandidate(env, pr, sha) {
  const combined = await github(env, "/commits/" + sha + "/status", "GET", undefined, 3000);
  if (combined.sha !== sha || !Array.isArray(combined.statuses)) throw new Error("Invalid commit status response");
  const status = combined.statuses.find(s => s.context === CONTEXT);
  if (!status) return null;
  const match = /^https:\/\/app\.circleci\.com\/workflow\/([0-9a-f-]{36})\/job\/([0-9a-f-]{36})$/i.exec(status.target_url || "");
  if (!match || !UUID.test(match[1]) || !UUID.test(match[2])) throw new Error("Unexpected policy status URL");
  const [, workflowId, jobId] = match;
  const workflow = await circle(env, "/workflow/" + workflowId);
  if (workflow.id !== workflowId || workflow.name !== "validation" ||
      workflow.project_slug !== PROJECT_SLUG || !UUID.test(workflow.pipeline_id || ""))
    throw new Error("Unexpected workflow");
  const pipeline = await circle(env, "/pipeline/" + workflow.pipeline_id);
  if (pipeline.id !== workflow.pipeline_id || pipeline.project_slug !== workflow.project_slug ||
      !matchesPipelineCheckout(pipeline, pr, sha))
    throw new Error("Pipeline does not match PR head and repository");
  if (!TERMINAL.has(workflow.status)) return null;
  const list = await circle(env, "/workflow/" + workflowId + "/job");
  if (!Array.isArray(list.items) || list.next_page_token) throw new Error("Incomplete workflow jobs");
  const jobs = list.items.filter(j => j.name === JOB);
  const job = jobs[0];
  if (jobs.length !== 1 || job.id !== jobId || job.type !== "build" ||
      job.project_slug !== workflow.project_slug || !TERMINAL.has(job.status) ||
      !Array.isArray(job.dependencies) || job.dependencies.length ||
      Object.keys(job.requires || {}).length ||
      list.items.some(j => j.dependencies?.includes(jobId) || Object.hasOwn(j.requires || {}, jobId)))
    throw new Error("Update policy job is not an independent verified job");
  return {workflowId, jobId};
}

// One durable queue per PR head. A later label edit waits for the previous
// rerun to finish. Only the normal CircleCI job can publish its status.
export class PolicyReruns {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.storage = ctx.storage; }

  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const event = await request.json();
      let state = await this.storage.get("state");
      if (state?.deliveries.includes(event.delivery)) {
        if (state.dirty && await this.storage.getAlarm() === null)
          await this.storage.setAlarm(Date.now() + 5000);
        return Response.json({queued:false, duplicate:true});
      }
      if (!state) state = {number:event.number, sha:event.sha, deliveries:[]};
      if (state.number !== event.number || state.sha !== event.sha) return new Response("Queue identity mismatch", {status:400});
      state.deliveries = [...state.deliveries.slice(-31), event.delivery];
      state.dirty = true;
      state.deadline = Date.now() + WAIT_MS;
      await this.storage.put("state", state);
      if (await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now() + 5000);
      return Response.json({queued:true}, {status:202});
    });
  }

  async alarm() {
    // Bound external calls, serialize queue updates and keep the POST at most once
    // per recorded attempt; an ambiguous POST requires manual reconciliation.
    return this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.storage.get("state");
      if (!state?.dirty) return;
      try {
        if (state.submitting) throw new Error("Previous rerun submission is ambiguous; reconcile manually");
        if (Date.now() >= state.deadline) throw new Error("Timed out waiting for policy job");
        const pr = await github(this.env, "/pulls/" + state.number, "GET", undefined, 3000);
        if (!validPull(pr, state.number, state.sha)) {
          state.dirty = false;
          await this.storage.put("state", state);
          return;
        }
        if (state.inFlight) {
          const previous = await circle(this.env, "/workflow/" + state.inFlight);
          if (previous.id !== state.inFlight) throw new Error("Unexpected rerun workflow");
          if (!TERMINAL.has(previous.status)) { await this.storage.setAlarm(Date.now() + POLL_MS); return; }
          // Wait for GitHub's status to point at the completed rerun before selecting again.
          const combined = await github(this.env, "/commits/" + state.sha + "/status", "GET", undefined, 3000);
          const status = combined.statuses?.find(s => s.context === CONTEXT);
          if (combined.sha !== state.sha || !status?.target_url?.startsWith("https://app.circleci.com/workflow/" + state.inFlight + "/job/")) {
            await this.storage.setAlarm(Date.now() + POLL_MS);
            return;
          }
          delete state.inFlight;
          await this.storage.put("state", state);
          await this.storage.setAlarm(Date.now() + 1000);
          return;
        }
        const candidate = await policyCandidate(this.env, pr, state.sha);
        if (!candidate) { await this.storage.setAlarm(Date.now() + POLL_MS); return; }
        state.submitting = true;
        await this.storage.put("state", state);
        const result = await circle(this.env, "/workflow/" + candidate.workflowId + "/rerun",
          {jobs:[candidate.jobId], enable_ssh:false, sparse_tree:true});
        if (!UUID.test(result.workflow_id || "") || result.workflow_id === candidate.workflowId)
          throw new Error("Invalid rerun workflow response");
        state.inFlight = result.workflow_id;
        state.dirty = false;
        delete state.submitting;
        await this.storage.put("state", state);
        console.log("Queued update policy rerun", state.number, state.sha, state.inFlight);
      } catch (error) {
        if (error instanceof RetryableRead && !state.submitting && Date.now() < state.deadline) {
          await this.storage.setAlarm(Date.now() + POLL_MS + Math.floor(Math.random() * POLL_MS));
          return;
        }
        // Never silently fall back to a full pipeline or fabricate a commit status.
        state.dirty = false;
        await this.storage.put("state", state);
        console.error("Update policy rerun requires attention", state.number, error.message);
      }
    });
  }
}

export async function handle(request,env) {
  const url=new URL(request.url);
  if(url.pathname!=="/github") return new Response("Not found",{status:404});
  if(request.method!=="POST") return new Response("Method not allowed",{status:405});
  if(!env.GITHUB_TOKEN || !env.WEBHOOK_SECRET) return new Response("Not configured",{status:503});
  const reader = request.body?.getReader();
  if (!reader) return new Response("Missing body", {status:400});
  const chunks = [];
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1048576) { await reader.cancel(); return new Response("Too large", {status:413}); }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  if(!await validSignature(body,env.WEBHOOK_SECRET,request.headers.get("X-Hub-Signature-256"))) return new Response("Unauthorized",{status:401});
  const event=request.headers.get("X-GitHub-Event");
  if(event==="ping") return new Response("pong");
  if(event!=="issue_comment" && event!=="pull_request" && event!=="issues") return new Response("Ignored");
  let p;
  try { p=JSON.parse(new TextDecoder().decode(body)); } catch { return new Response("Invalid JSON",{status:400}); }
  if (!p || typeof p !== "object" || Array.isArray(p)) return new Response("Invalid JSON object",{status:400});
  if (updateLabelEvent(event,p)) return enqueuePolicy(p,request,env);
  const number=authorizedNumber(event,p);
  if (!Number.isSafeInteger(number) || number < 1) return new Response("Ignored");
  const issue=await github(env,"/issues/"+number);
  if(issue.state!=="open") return new Response("Closed issue");
  if(event==="pull_request" && !issue.pull_request) return new Response("Ignored");
  if(event==="issues" && issue.pull_request) return new Response("Ignored");
  // GitHub caps the file list at 3,000 entries. Allow a final empty page.
  const files=issue.pull_request ? await pages(env,"/pulls/"+number+"/files",31) : [];
  const paths=files.flatMap(f=>[f.filename,...(f.previous_filename?[f.previous_filename]:[])]);
  // One issue read, at most 31 file pages, 17 label pages and one label write.
  const available=(await pages(env,"/labels",17)).map(l=>l.name);
  const selected=classify(issue,paths,available);
  if(selected.length) await github(env,"/issues/"+number+"/labels","POST",{labels:selected});
  // Labels are additive and idempotent. No bot comment avoids replay spam.
  return Response.json({added:selected,priority:"manual",update:"manual"});
}
export default {async fetch(request,env) {
  try { return await handle(request,env); }
  catch(error) { console.error("Label request failed",error.message); return new Response("Label request failed",{status:502}); }
}};
