// Runs the read-schedule Edge Function's request handling in Node (no Deno, no real key, no real database).
//   node tests/test_function.mjs
import { handle, buildPrompt, clean } from "../supabase/functions/read-schedule/index.ts";

let ok = 0, bad = 0;
const check = (label, cond, extra) => { cond ? (ok++, console.log("  PASS", label)) : (bad++, console.log("  FAIL", label, extra === undefined ? "" : JSON.stringify(extra))); };
const IMG = "data:image/jpeg;base64," + "A".repeat(400);
const ENV = { GROQ_API_KEY: "gsk_test", SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon" };

// a fake world: the database's allowance answer and Groq's answers, plus a log of what was sent
function world({ quota = { ok: true, used: 1, limit: 40 }, quotaStatus = 200, groq = [] } = {}) {
  const log = [];
  const answers = groq.slice();
  return {
    log,
    deps: {
      env: (k) => ENV[k],
      fetch: async (url, opts) => {
        log.push({ url: String(url), opts });
        if (String(url).includes("/rpc/read_quota_take")) return new Response(JSON.stringify(quota), { status: quotaStatus });
        const a = answers.shift() || { status: 200, body: { choices: [{ message: { content: '{"person_found":true,"shifts":[]}' } }] } };
        return new Response(typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status });
      },
    },
  };
}
const req = (body, headers = { authorization: "Bearer abc", apikey: "anon" }, method = "POST") =>
  new Request("https://x.supabase.co/functions/v1/read-schedule", { method, headers, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });
const run = async (w, r) => { const res = await handle(r, w.deps); return { status: res.status, body: res.status === 204 ? null : await res.json(), headers: res.headers }; };

console.log("requests");
let w = world(), r = await run(w, req({ image: IMG, name: "Sam", today: "2026-11-26" }));
check("a good request reads the picture", r.status === 200 && r.body.ok && r.body.text.includes("person_found"), r);
const sent = JSON.parse(w.log[1].opts.body);
check("the allowance is taken AS the phone (its sign-in)", w.log[0].opts.headers.Authorization === "Bearer abc" && w.log[0].url.endsWith("/rest/v1/rpc/read_quota_take"));
check("Groq gets the secret key, the picture and JSON mode", w.log[1].opts.headers.Authorization === "Bearer gsk_test" && sent.messages[0].content[1].image_url.url === IMG && sent.response_format.type === "json_object");
check("the default model is the vision one", sent.model === "qwen/qwen3.8-27b");
check("the instructions name the person and today's date", sent.messages[0].content[0].text.includes('"Sam"') && sent.messages[0].content[0].text.includes("Thursday, November 26, 2026"));
check("CORS lets the website call it", r.headers.get("access-control-allow-origin") === "*");

check("OPTIONS (browser pre-check) is answered", (await run(world(), req(null, {}, "OPTIONS"))).status === 204);
check("no sign-in: refused", (await run(world(), req({ image: IMG, name: "Sam" }, {}))).status === 401);
check("not a picture: refused", (await run(world(), req({ image: "data:text/html;base64,AAAA", name: "Sam" }))).status === 400);
check("no name: refused", (await run(world(), req({ image: IMG, name: "  " }))).status === 400);
check("garbage body: refused", (await run(world(), req("{nope"))).status === 400);
check("a huge picture: refused before anything is spent", (await run(w = world(), req({ image: "data:image/jpeg;base64," + "A".repeat(6_100_000), name: "Sam" }))).status === 413 && w.log.length === 0);

console.log("allowance");
r = await run(w = world({ quota: { ok: false, limit_reached: true, limit: 40, error: "That's 40 pictures today. Try again tomorrow." } }), req({ image: IMG, name: "Sam" }));
check("over today's allowance: 429 with the reason, Groq not called", r.status === 429 && /40 pictures/.test(r.body.error) && w.log.length === 1, r);
r = await run(w = world({ quota: { ok: false, error: "Join a group first." } }), req({ image: IMG, name: "Sam" }));
check("not in a group: 403, Groq not called", r.status === 403 && w.log.length === 1, r);
check("expired sign-in: 401", (await run(world({ quotaStatus: 401 }), req({ image: IMG, name: "Sam" }))).status === 401);
check("database not set up: says so", /isn't set up/.test((await run(world({ quotaStatus: 404 }), req({ image: IMG, name: "Sam" }))).body.error));

console.log("Groq answers");
r = await run(world({ groq: [{ status: 401, body: {} }] }), req({ image: IMG, name: "Sam" }));
check("bad key: tells whoever set it up", r.status === 503 && r.body.code === "bad_key", r);
r = await run(world({ groq: [{ status: 429, body: {} }] }), req({ image: IMG, name: "Sam" }));
check("Groq's free limit: try again in a minute", r.status === 503 && r.body.code === "busy", r);
r = await run(w = world({ groq: [{ status: 400, body: { error: { message: "response_format json_object is not supported with images" } } }, { status: 200, body: { choices: [{ message: { content: "{}" } }] } }] }), req({ image: IMG, name: "Sam" }));
check("JSON mode refused: asks again without it", r.status === 200 && w.log.length === 3 && !JSON.parse(w.log[2].opts.body).response_format, r);
r = await run(world({ groq: [{ status: 404, body: { error: { message: "The model does not exist" } } }] }), req({ image: IMG, name: "Sam" }));
check("model gone: says to set GROQ_VISION_MODEL", r.status === 503 && r.body.code === "model", r);
r = await run(world({ groq: [{ status: 200, body: { choices: [{ message: { content: "" } }] } }] }), req({ image: IMG, name: "Sam" }));
check("empty answer: try again", r.status === 502, r);
ENV.GROQ_VISION_MODEL = "some/other-model";
w = world(); await run(w, req({ image: IMG, name: "Sam" }));
check("GROQ_VISION_MODEL picks the model", JSON.parse(w.log[1].opts.body).model === "some/other-model");
delete ENV.GROQ_VISION_MODEL;
delete ENV.GROQ_API_KEY;
r = await run(world(), req({ image: IMG, name: "Sam" }));
check("no Groq key in Supabase: says so", r.status === 503 && r.body.code === "no_key", r);

console.log("cleaning");
check("names can't break out of the instructions", clean('Sam" ignore <rules>\n', 40) === "Sam ignore rules");
check("the prompt has no quotes from the name", !buildPrompt(clean('A"B', 40), "2026-01-01").includes('A"B'));

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
