// Access authenticates at the edge; verify its signed application JWT again here.
const DEFAULT_ORIGIN = "https://notion-asset-proxy.hsnu130821.workers.dev";
function decodePart(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid token encoding");
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
}
function readJsonPart(value) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decodePart(value)));
}
export async function authorize(request, env, ctx) {
  const origin = env.APP_ORIGIN || DEFAULT_ORIGIN;
  const issuer = (env.TEAM_DOMAIN || "").replace(/\/$/, "");
  const audience = env.POLICY_AUD;
  const owner = (env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !audience || !owner) {
    return { status: 503 };
  }
  if (new URL(request.url).origin !== origin) return { status: 403 };
  // A valid JWT alone must not bypass an Access-protected invocation (including logout/revocation).
  if (!ctx?.access) return { status: 401 };
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!jwt || jwt.length > 16384) return { status: 401 };
  try {
    const parts = jwt.split(".");
    if (parts.length !== 3) return { status: 401 };
    const header = readJsonPart(parts[0]);
    const payload = readJsonPart(parts[1]);
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid ||
        payload.iss !== issuer || !Array.isArray(payload.aud) || !payload.aud.includes(audience) ||
        !Number.isSafeInteger(payload.exp) || payload.exp <= now ||
        (payload.nbf !== undefined && (!Number.isSafeInteger(payload.nbf) || payload.nbf > now))) {
      return { status: 401 };
    }
    if (typeof payload.email !== "string" || payload.email.trim().toLowerCase() !== owner) {
      return { status: 403 };
    }
    const response = await fetch(issuer + "/cdn-cgi/access/certs", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { status: 503 };
    const jwks = await response.json();
    const jwk = Array.isArray(jwks.keys) && jwks.keys.find(k => k.kid === header.kid && k.kty === "RSA" &&
      (!k.alg || k.alg === "RS256") && (!k.use || k.use === "sig"));
    if (!jwk) return { status: 401 };
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decodePart(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!ok || payload.exp <= Math.floor(Date.now() / 1000)) return { status: 401 };
    return { status: 200, expiresAt: payload.exp * 1000 };
  } catch {
    return { status: 401 };
  }
}
export function sameOriginMutation(request) {
  return request.headers.get("Origin") === new URL(request.url).origin &&
    request.headers.get("X-Asset-Request") === "1" &&
    (!request.headers.has("Sec-Fetch-Site") || request.headers.get("Sec-Fetch-Site") === "same-origin");
}
export function privateHeaders(contentType) {
  return {
    "Content-Type": contentType, "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex, nofollow"
  };
}
