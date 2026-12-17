 import { fail, gate } from "../lib/http";

export const config = { runtime: "edge" };

const DEFAULT_URL = "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com/v1/audio/synthesize";
const MAX_CHARS = 700;

type VoiceMap = Record<string, { language: string; voice: string }>;

function voices(): VoiceMap {
  const fallback: VoiceMap = { en: { language: "en-US", voice: "Magpie-Multilingual.EN-US.Aria" } };
  const raw = process.env.TTS_VOICES_JSON;
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as VoiceMap;
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return fail("method_not_allowed", 405);

  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) return fail("config", 500);

  const gated = await gate(req, "tts", 40);
  if (gated instanceof Response) return gated;

  let body: { text?: unknown; lang?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("bad_request", 400);
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const lang = typeof body.lang === "string" ? body.lang.slice(0, 5).toLowerCase() : "en";
  if (!text || text.length > MAX_CHARS) return fail("bad_request", 400);

  // Languages without a configured NVIDIA voice answer 501 so the app speaks with the phone's own voice instead.
  const voice = voices()[lang];
  if (!voice) return fail("tts_language_unsupported", 501);

  const form = new FormData();
  form.append("text", text);
  form.append("language", voice.language);
  form.append("voice", voice.voice);
  form.append("encoding", process.env.TTS_ENCODING || "LINEAR_PCM");
  form.append("sample_rate_hz", process.env.TTS_SAMPLE_RATE || "22050");

  let upstream: Response;
  try {
    upstream = await fetch(process.env.NVIDIA_TTS_URL || DEFAULT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "audio/wav, audio/*" },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return fail("upstream", 502);
  }

  if (!upstream.ok || !upstream.body) {
    console.error(`[tts] upstream status ${upstream.status}`);
    await upstream.body?.cancel().catch(() => undefined);
    return fail("upstream", 502);
  }

  return new Response(upstream.body, {
    headers: {
      "Content-Type": upstream.headers.get("content-type") || "audio/wav",
      "Cache-Control": "no-store",
    },
  });
}
