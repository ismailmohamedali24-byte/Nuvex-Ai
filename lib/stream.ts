import { TOOL_NAMES } from "./tools";

// Turns NVIDIA's OpenAI-style SSE stream into a tiny NDJSON protocol for the app:
//   {"c":"..."}                                   answer text
//   {"r":"..."}                                   reasoning text
//   {"tools":[{"id","name","args":{...}}]}        tool calls (sent once, at the end)
//   {"error":"upstream"} | {"done":true}

interface ToolDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}
interface Chunk {
  choices?: {
    delta?: {
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: ToolDelta[];
    };
  }[];
}

export interface ToolCallOut {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function partialTagLength(s: string, tag: string): number {
  for (let k = Math.min(tag.length - 1, s.length); k > 0; k--) {
    if (tag.startsWith(s.slice(-k))) return k;
  }
  return 0;
}

/** Splits inline <think>…</think> blocks out of answer text, safe across chunk boundaries. */
export function makeThinkSplitter() {
  let buf = "";
  let inThink = false;
  return (chunk: string, flush = false): { r: string; c: string } => {
    buf += chunk;
    let r = "";
    let c = "";
    for (;;) {
      const tag = inThink ? "</think>" : "<think>";
      const i = buf.indexOf(tag);
      if (i >= 0) {
        const before = buf.slice(0, i);
        if (inThink) r += before;
        else c += before;
        buf = buf.slice(i + tag.length);
        inThink = !inThink;
        continue;
      }
      const keep = flush ? 0 : partialTagLength(buf, tag);
      const emit = buf.slice(0, buf.length - keep);
      buf = buf.slice(buf.length - keep);
      if (inThink) r += emit;
      else c += emit;
      break;
    }
    return { r, c };
  };
}

/** Reads the upstream SSE body and calls emit() for each NDJSON event. Never throws. */
export async function pumpNvidia(upstream: ReadableStream<Uint8Array>, emit: (o: object) => void): Promise<void> {
  const decoder = new TextDecoder();
  const split = makeThinkSplitter();
  const pending = new Map<number, { id: string; name: string; args: string }>();

  const out = (p: { r: string; c: string }) => {
    if (p.r) emit({ r: p.r });
    if (p.c) emit({ c: p.c });
  };

  const reader = upstream.getReader();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;

        let json: Chunk;
        try {
          json = JSON.parse(data) as Chunk;
        } catch {
          continue;
        }
        const delta = json.choices?.[0]?.delta;
        if (!delta) continue;

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === "string" && reasoning) emit({ r: reasoning });
        if (typeof delta.content === "string" && delta.content) out(split(delta.content));

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = typeof tc.index === "number" ? tc.index : 0;
            const cur = pending.get(idx) ?? { id: "", name: "", args: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (typeof tc.function?.arguments === "string") cur.args += tc.function.arguments;
            pending.set(idx, cur);
          }
        }
      }
    }
    out(split("", true));

    const tools: ToolCallOut[] = [];
    for (const [idx, t] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      if (!TOOL_NAMES.has(t.name)) continue; // ignore anything that is not one of our tools
      let args: unknown = {};
      if (t.args.trim()) {
        try {
          args = JSON.parse(t.args);
        } catch {
          continue; // malformed arguments: drop rather than guess
        }
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) continue;
      tools.push({ id: t.id || `call_${idx}`, name: t.name, args: args as Record<string, unknown> });
    }
    if (tools.length) emit({ tools: tools.slice(0, 4) });
    emit({ done: true });
  } catch {
    emit({ error: "upstream" });
  }
}
