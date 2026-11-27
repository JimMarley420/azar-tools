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
async function github(env, path, method="GET", body) {
  const response = await fetch(API + path, {method, redirect:"manual", headers:{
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
