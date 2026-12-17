import { fail, gate } from "../lib/http";
import { parseBody } from "../lib/parse";
import { pumpNvidia } from "../lib/stream";
import { SYSTEM_PROMPT, TOOLS } from "../lib/tools";

export const config = { runtime: "edge" };

const MAX_BODY_BYTES = 4_000_000;

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return fail("method_not_allowed", 405);

  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) return fail("config", 500);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail("image_too_large", 413);

  const gated = await gate(req, "chat", 20);
  if (gated instanceof Response) return gated;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return fail("bad_request", 400);
  }
  const parsed = parseBody(json);
  if ("error" in parsed) return fail(parsed.error, 400);

  // Smart routing: a photo in the latest message goes to the vision model, everything else to the text model.
  const hasImage = Boolean(parsed.messages[parsed.messages.length - 1].image);
  const model = hasImage
    ? process.env.NVIDIA_VISION_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b"
    : process.env.NVIDIA_TEXT_MODEL || "nvidia/nemotron-3-ultra-550b-a55b";
  const baseUrl = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/$/, "");

  const messages = [
    { role: "system", content: SYSTEM_PROMPT(parsed.now, parsed.lang) },
    ...parsed.messages.map((m) =>
      m.image
        ? {
            role: m.role,
            content: [
              { type: "text", text: m.content },
              // Forwarded straight from memory to NVIDIA. Never stored.
              { type: "image_url", image_url: { url: m.image } },
            ],
          }
        : { role: m.role, content: m.content }
    ),
  ];

  const base = {
    model,
    messages,
    stream: true,
    max_tokens: parsed.deep ? 8192 : 2048,
    temperature: parsed.deep ? 0.6 : 0.5,
    top_p: 0.95,
  };

  // Most capable request first, then progressively simpler ones if NVIDIA rejects a parameter (HTTP 400).
  const attempts: object[] = hasImage
    ? [base]
    : [
        { ...base, tools: TOOLS, tool_choice: "auto", chat_template_kwargs: { enable_thinking: parsed.deep } },
        { ...base, tools: TOOLS, tool_choice: "auto" },
        base,
      ];

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (o: object) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(o) + "\n"));
        } catch {
          open = false;
        }
      };
      const close = () => {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      try {
        let upstream: Response | null = null;
        for (const body of attempts) {
          upstream = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify(body),
            signal: req.signal, // app pressed Stop / left -> cancel upstream too
          });
          if (upstream.status !== 400) break;
          await upstream.body?.cancel().catch(() => undefined);
        }

        if (!upstream || !upstream.ok || !upstream.body) {
          console.error(`[nvidia] upstream status ${upstream?.status} (model ${model})`);
          const code =
            upstream?.status === 429 ? "rate_limited" : upstream?.status === 401 || upstream?.status === 403 ? "config" : "upstream";
          emit({ error: code });
          return;
        }
        await pumpNvidia(upstream.body, emit);
      } catch {
        emit({ error: "upstream" });
      } finally {
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
