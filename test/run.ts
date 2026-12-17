// Offline tests: mocks Google's key set and NVIDIA, then drives the real edge handlers.
import { SignJWT, exportJWK, generateKeyPair } from "jose";

process.env.NVIDIA_API_KEY = "test-key";
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "nuvex-test";
process.env.RATE_LIMIT_PER_MINUTE = "6";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log("  ok  ", name);
  else {
    failures++;
    console.error("  FAIL", name, extra ?? "");
  }
}

// ── mocks ────────────────────────────────────────────────────────────────
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const enc = new TextEncoder();
const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

const nvidiaCalls: { url: string; body: any }[] = [];
let rejectToolsWith400 = false;
let ttsBody = null as FormData | null;
const ttsField = (k: string) => (ttsBody ? String(ttsBody.get(k)) : "");
let userCounter = 0;

function chatStream(kind: "tools" | "text") {
  const parts =
    kind === "tools"
      ? [
          sse({ choices: [{ delta: { reasoning_content: "need a call. " } }] }),
          sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "call_contact", arguments: '{"na' } }] } }] }),
          sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'me":"أحمد"}' } }] } }] }),
          sse({ choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", function: { name: "evil_tool", arguments: "{}" } }] } }] }),
          "data: [DONE]\n\n",
        ]
      : [
          sse({ choices: [{ delta: { content: "<thi" } }] }),
          sse({ choices: [{ delta: { content: "nk>hmm</thi" } }] }),
          sse({ choices: [{ delta: { content: "nk>Hello مرحبا" } }] }),
          "data: [DONE]\n\n",
        ];
  const bytes = enc.encode(parts.join(""));
  const mid = Math.floor(bytes.length / 3); // split mid-line on purpose
  return new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, mid));
      c.enqueue(bytes.slice(mid));
      c.close();
    },
  });
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (url.includes("securetoken@system.gserviceaccount.com")) {
    return new Response(JSON.stringify({ keys: [jwk] }), {
      headers: { "content-type": "application/json", "cache-control": "max-age=300" },
    });
  }
  if (url.endsWith("/chat/completions")) {
    const body = JSON.parse(init.body);
    nvidiaCalls.push({ url, body });
    if (rejectToolsWith400 && body.tools) return new Response("bad", { status: 400 });
    const hasUserText = JSON.stringify(body.messages).includes("call ahmed");
    return new Response(chatStream(hasUserText ? "tools" : "text"), { headers: { "content-type": "text/event-stream" } });
  }
  if (url.includes("/v1/audio/synthesize")) {
    ttsBody = init.body as FormData;
    return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/wav" } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const token = (project = "nuvex-test", sub = `user-${++userCounter}`) =>
  new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject(sub)
    .setIssuer(`https://securetoken.google.com/${project}`)
    .setAudience(project)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

const chat = (await import("../api/chat.ts")).default;
const tts = (await import("../api/tts.ts")).default;

const post = (handler: (r: Request) => Promise<Response>, body: unknown, tok?: string) =>
  handler(
    new Request("https://x.test/api", {
      method: "POST",
      headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
      body: JSON.stringify(body),
    })
  );

async function readEvents(res: Response) {
  const text = await res.text();
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const ctx = { now: "2026-12-12T10:00:00+02:00", lang: "ar" };

// ── tests ────────────────────────────────────────────────────────────────
console.log("auth");
{
  const r1 = await post(chat, { messages: [{ role: "user", content: "hi" }] });
  check("no token -> 401", r1.status === 401);
  const r2 = await post(chat, { messages: [{ role: "user", content: "hi" }] }, "abc.def.ghi");
  check("garbage token -> 401", r2.status === 401);
  const r3 = await post(chat, { messages: [{ role: "user", content: "hi" }] }, await token("other-project"));
  check("token from another Firebase project -> 401", r3.status === 401);
  const r4 = await chat(new Request("https://x.test/api", { method: "GET" }));
  check("GET -> 405", r4.status === 405);
}

console.log("validation");
{
  const t = await token();
  const bad = [
    { messages: [] },
    { messages: [{ role: "system", content: "x" }] },
    { messages: [{ role: "assistant", content: "x" }] },
    { messages: [{ role: "user", content: 5 }] },
    { messages: [{ role: "user", content: "x", image: "http://evil/x.png" }] },
    { messages: [{ role: "user", content: "x", image: "data:image/svg+xml;base64,AAAA" }] },
  ];
  for (const [i, b] of bad.entries()) {
    const r = await post(chat, b, t);
    check(`bad body #${i} -> 400`, r.status === 400, r.status);
  }
}

console.log("streaming + think splitting");
{
  nvidiaCalls.length = 0;
  const res = await post(chat, { messages: [{ role: "user", content: "hello" }], deep: true, context: ctx }, await token());
  const ev = await readEvents(res);
  const c = ev.map((e) => e.c ?? "").join("");
  const r = ev.map((e) => e.r ?? "").join("");
  check("200", res.status === 200);
  check("answer text", c === "Hello مرحبا", c);
  check("inline <think> moved to reasoning", r === "hmm", r);
  check("done event", ev.at(-1)?.done === true);
  const sent = nvidiaCalls[0].body;
  check("text model used", sent.model === "nvidia/nemotron-3-ultra-550b-a55b");
  check("tools attached + deep thinking flag", sent.tools?.length === 7 && sent.chat_template_kwargs?.enable_thinking === true);
  check("system prompt contains current time", sent.messages[0].content.includes("2026-12-12T10:00:00+02:00"));
}

console.log("tool calls");
{
  const res = await post(chat, { messages: [{ role: "user", content: "call ahmed" }], context: ctx }, await token());
  const ev = await readEvents(res);
  const tools = ev.find((e) => e.tools)?.tools;
  check("one valid tool, unknown tool dropped", tools?.length === 1 && tools[0].name === "call_contact", JSON.stringify(tools));
  check("arguments reassembled from fragments", tools?.[0].args?.name === "أحمد", JSON.stringify(tools));
  check("reasoning forwarded", ev.some((e) => e.r === "need a call. "));
}

console.log("fallback when NVIDIA rejects tools");
{
  rejectToolsWith400 = true;
  nvidiaCalls.length = 0;
  const res = await post(chat, { messages: [{ role: "user", content: "hello" }], context: ctx }, await token());
  const ev = await readEvents(res);
  rejectToolsWith400 = false;
  check("retried 3 times, last without tools", nvidiaCalls.length === 3 && !nvidiaCalls[2].body.tools, nvidiaCalls.length);
  check("still answered", ev.map((e) => e.c ?? "").join("") === "Hello مرحبا");
}

console.log("vision routing");
{
  nvidiaCalls.length = 0;
  const img = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const res = await post(
    chat,
    {
      messages: [
        { role: "user", content: "old", image: img },
        { role: "assistant", content: "ok" },
        { role: "user", content: "what is this?", image: img },
      ],
      context: ctx,
    },
    await token()
  );
  await readEvents(res);
  const sent = nvidiaCalls[0].body;
  check("vision model used", sent.model === "nvidia/nemotron-3.5-super-vl-120b-a12b");
  check("no tools sent to vision model", !sent.tools);
  const withImages = sent.messages.filter((m: any) => Array.isArray(m.content));
  check("only the latest message keeps its image", withImages.length === 1);
}

console.log("TTS");
{
  const t = await token();
  const ok = await post(tts, { text: "Hello there", lang: "en" }, t);
  check("english -> audio", ok.status === 200 && ok.headers.get("content-type") === "audio/wav");
  check("voice + language sent to NVIDIA", ttsField("voice") === "Magpie-Multilingual.EN-US.Aria" && ttsField("language") === "en-US");
  const ar = await post(tts, { text: "مرحبا", lang: "ar" }, t);
  check("arabic -> 501 so the app uses the phone voice", ar.status === 501);
  const long = await post(tts, { text: "x".repeat(800), lang: "en" }, t);
  check("too long -> 400", long.status === 400);
  const noauth = await post(tts, { text: "hi", lang: "en" });
  check("no token -> 401", noauth.status === 401);
}

console.log("rate limit");
{
  const t = await token("nuvex-test", "spammer");
  const codes: number[] = [];
  for (let i = 0; i < 9; i++) codes.push((await post(chat, { messages: [] }, t)).status);
  check("6 allowed through the gate (400 = reached validation), rest 429", codes.filter((c) => c === 400).length === 6 && codes.filter((c) => c === 429).length === 3, codes.join(","));
}

globalThis.fetch = realFetch;
if (failures) {
  console.error(`\n${failures} test(s) FAILED`);
  process.exit(1);
}
console.log("\nALL BACKEND TESTS PASSED");
