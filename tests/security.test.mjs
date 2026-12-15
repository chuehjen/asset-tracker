import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const html = await readFile(new URL("ledger.html", root), "utf8");
const { registerHooks } = await import("node:module");
const hook = registerHooks({ load(url, context, nextLoad) {
  if (url === new URL("ledger.html", root).href) return {
    format: "module", source: "export default " + JSON.stringify(html) + ";", shortCircuit: true
  };
  return nextLoad(url, context);
}});
const { default: worker } = await import(new URL("worker.js", root).href);
hook.deregister();
const origin = "https://test-ledger.example";
const env = { APP_ORIGIN: origin, TEAM_DOMAIN: "https://test-team.cloudflareaccess.com",
  OWNER_EMAIL: "owner@example.test", POLICY_AUD: "test-audience", NOTION_TOKEN: "mock", DB_ID: "mock", OPENROUTER_API_KEY: "mock" };
const ctx = { access: {} };
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign","verify"]);
const key = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "test-key", alg: "RS256", use: "sig" };
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
async function token(overrides = {}, headerOverrides = {}) {
  const h = b64({ alg: "RS256", kid: "test-key", ...headerOverrides });
  const p = b64({ iss: env.TEAM_DOMAIN, aud: [env.POLICY_AUD], email: env.OWNER_EMAIL, exp: Math.floor(Date.now()/1000)+300, ...overrides });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, Buffer.from(h+"."+p));
  return h+"."+p+"."+Buffer.from(sig).toString("base64url");
}
const owner = await token();
const expired = await token({ exp: Math.floor(Date.now()/1000)-10 });
const other = await token({ email: "other@example.test" });
const wrongAud = await token({ aud: ["wrong"] });
const wrongIssuer = await token({ iss: "https://wrong.cloudflareaccess.com" });
const future = await token({ nbf: Math.floor(Date.now()/1000)+100 });
const wrongAlg = await token({}, { alg: "none" });
const forged = owner.split(".").slice(0,2).join(".") + "." + Buffer.alloc(256).toString("base64url");
const routes = [
  ["GET","/"], ["GET","/ledger.html"], ["GET","/snapshots"], ["GET","/rates"],
  ["GET","/session"], ["POST","/snapshots"], ["PATCH","/snapshots/fake"], ["DELETE","/snapshots/fake"],
  ["POST","/parse"], ["POST","/analyze"], ["OPTIONS","/snapshots"], ["HEAD","/snapshots"]
];
const sample = { year: 2099, month: 1, wechat: 1, rateUSD: 1, rateTWD: 1, cathaysec: 0, beijing: 0, alibonusrmb: 0, firstrade: 0 };
let upstreamCalls = [];
const page = { id: "fake", properties: { year: {number: 2099}, month: {number:1}, wechat:{number:1} } };
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u === env.TEAM_DOMAIN + "/cdn-cgi/access/certs") return Response.json({keys:[key]});
  upstreamCalls.push({ url:u, method:options.method || "GET" });
  if (u.includes("notion.com") && u.endsWith("/query")) return Response.json({ results:[page] });
  if (u.includes("notion.com") && options.method === "PATCH" && JSON.parse(options.body).in_trash) return Response.json({id:"fake",in_trash:true});
  if (u.includes("notion.com")) return Response.json(page);
  if (u.includes("open.er-api.com")) return Response.json({rates:{USD:1,TWD:1}});
  if (u.includes("openrouter.ai")) return Response.json({choices:[{message:{content:"synthetic analysis"}}]});
  throw Error("Unexpected mock endpoint");
};
function request(method,path,jwt=owner,context=ctx,overrides={}, envOverrides={}, base=origin) {
  const headers = { "Content-Type":"application/json", Origin:origin, "X-Asset-Request":"1", ...overrides };
  if (jwt) headers["Cf-Access-Jwt-Assertion"]=jwt;
  const body = path === "/analyze" ? {current:sample} : path === "/parse" ? {text:"微信 1"} : sample;
  return worker.fetch(new Request(base+path,{method,headers,...(["POST","PATCH"].includes(method)?{body:JSON.stringify(body)}:{})}),{...env,...envOverrides},context);
}
for (const [name,jwt,context] of [
  ["anonymous",null,ctx],["no trusted Access context",owner,{}],["expired",expired,ctx],["other account",other,ctx],
  ["wrong audience",wrongAud,ctx],["wrong issuer",wrongIssuer,ctx],["future token",future,ctx],["wrong algorithm",wrongAlg,ctx],["bad signature",forged,ctx]
]) {
  test(name+" cannot access any protected route or upstream",async()=>{
    upstreamCalls=[];
    for (const [method,path] of routes) {
      const r=await request(method,path,jwt,context);
      assert.ok([401,403].includes(r.status),method+" "+path);
      assert.match(r.headers.get("cache-control"),/no-store/);
    }
    assert.equal(upstreamCalls.length,0);
  });
}
test("missing configuration, legacy password, alternate/preview origin and cross-site mutation fail closed",async()=>{
  upstreamCalls=[];
  assert.equal((await request("GET","/snapshots",owner,ctx,{}, {OWNER_EMAIL:""})).status,503);
  assert.equal((await request("GET","/snapshots",null,{},{"X-App-Key":"old"})).status,401);
  assert.equal((await request("GET","/snapshots",owner,ctx,{},{},"https://preview.example")).status,403);
  for(const method of ["POST","PATCH","DELETE"]) {
    const path=method==="POST"?"/snapshots":"/snapshots/fake";
    assert.equal((await request(method,path,owner,ctx,{Origin:"https://other.example"})).status,403);
    assert.equal((await request(method,path,owner,ctx,{"X-Asset-Request":""})).status,403);
  }
  assert.equal(upstreamCalls.length,0);
});
test("owner can read, add/edit/delete synthetic mock snapshots and manually use AI",async()=>{
  upstreamCalls=[];
  for (const [method,path] of routes.slice(0,10)) {
    const r=await request(method,path);
    assert.equal(r.status,200,method+" "+path);
    assert.match(r.headers.get("cache-control"),/private.*no-store/);
    assert.equal(r.headers.get("cloudflare-cdn-cache-control"),"no-store");
    assert.equal(r.headers.get("access-control-allow-origin"),null);
    if(path==="/session") assert.ok((await r.json()).expiresAt>Date.now());
    else await r.text();
  }
  assert.equal(upstreamCalls.filter(x=>x.url.includes("notion.com")).length,4);
  assert.equal(upstreamCalls.filter(x=>x.url.includes("openrouter.ai")).length,1);
});
test("HTML script syntax, relative API, no legacy password, explicit login/logout and previews disabled", async()=>{
  const inline=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(()=>new Function(inline));
  assert.doesNotMatch(inline,/X-App-Key|editPassword|localStorage|sessionStorage/);
  assert.match(inline,/\/cdn-cgi\/access\/logout/);
  assert.match(inline,/protectedFetch\('\/snapshots'\)/);
  assert.match(await readFile(new URL("wrangler.toml",root),"utf8"),/preview_urls = false/);
});
