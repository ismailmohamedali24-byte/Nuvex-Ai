export const MAX_BODY_BYTES_DEFAULT = 4_000_000;
const MAX_MESSAGES = 30;
const MAX_CHARS = 8000;
const MAX_IMAGE_CHARS = 3_500_000;
const IMAGE_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const NOW_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;

type ClientMsg = { role: "user" | "assistant"; content: string; image?: string };
type Parsed = { messages: ClientMsg[]; deep: boolean; now: string; lang: "ar" | "en" } | { error: string };

export function parseBody(body: unknown): Parsed {
  if (!body || typeof body !== "object") return { error: "bad_request" };
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.messages) || b.messages.length === 0 || b.messages.length > MAX_MESSAGES) {
    return { error: "bad_request" };
  }

  const out: ClientMsg[] = [];
  for (const raw of b.messages) {
    if (!raw || typeof raw !== "object") return { error: "bad_request" };
    const m = raw as Record<string, unknown>;
    if (m.role !== "user" && m.role !== "assistant") return { error: "bad_request" };
    if (typeof m.content !== "string" || m.content.length > MAX_CHARS) return { error: "bad_request" };
    const msg: ClientMsg = { role: m.role, content: m.content };
    if (m.image !== undefined) {
      if (typeof m.image !== "string" || m.image.length > MAX_IMAGE_CHARS) return { error: "image_too_large" };
      if (!IMAGE_RE.test(m.image)) return { error: "image_invalid" };
      msg.image = m.image;
    }
    out.push(msg);
  }
  if (out[out.length - 1].role !== "user") return { error: "bad_request" };
  out.forEach((m, i) => {
    if (i !== out.length - 1) delete m.image; // only the latest message may carry an image
  });

  const ctx = (b.context && typeof b.context === "object" ? b.context : {}) as Record<string, unknown>;
  const now = typeof ctx.now === "string" && NOW_RE.test(ctx.now) ? ctx.now : new Date().toISOString();
  const lang = ctx.lang === "en" ? "en" : "ar";

  return { messages: out, deep: b.deep === true, now, lang };
}

