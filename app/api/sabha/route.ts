import { writeCache } from "@/lib/cache";
import { runSabha } from "@/lib/council";
import { cleanQuestion, clientIp, guard, researchQuestionError } from "@/lib/guard";
import { encodeSSE } from "@/lib/sse";
import type { Brief, SabhaEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    question?: unknown;
    demoId?: unknown;
    forceDemo?: unknown;
  } | null;
  const raw = body?.question;
  if (typeof raw !== "string" || !raw.trim()) {
    return Response.json({ error: "Ask a question, from 3 to 500 characters." }, { status: 400 });
  }
  const rejection = researchQuestionError(raw);
  if (rejection) {
    return Response.json({ error: rejection }, { status: 400 });
  }
  const question = cleanQuestion(raw);
  if (!question) {
    return Response.json({ error: "Ask a question, from 3 to 500 characters." }, { status: 400 });
  }
  const demoId = typeof body?.demoId === "string" && /^[a-z0-9-]{1,40}$/.test(body.demoId) ? body.demoId : undefined;
  const forceDemo = body?.forceDemo === true;
  const gate = guard.takeSlot(clientIp(request));
  if (!gate.ok) {
    const message =
      gate.reason === "busy"
        ? "The council is already in session. Wait a few seconds and try again."
        : "Too many questions from this network. Wait a minute and try again.";
    return Response.json({ error: message }, { status: 429 });
  }

  const encoder = new TextEncoder();
  const events: SabhaEvent[] = [];
  let brief: Brief | null = null;

  const stream = new ReadableStream({
    async start(controller) {
      const beat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          /* the client already left */
        }
      }, 4000);
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(encodeSSE(event, data)));
      };
      try {
        brief = await runSabha({
          question,
          demoId,
          forceDemo,
          send: async (event) => {
            events.push(event);
            if (event.type === "brief") brief = event.brief;
            send(event.type, event);
          },
        });
        if (brief) writeCache(question, brief, events);
        send("done", { ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The sabha failed.";
        send("error", { message });
      } finally {
        clearInterval(beat);
        gate.release();
        controller.close();
      }
    },
    cancel() {
      gate.release();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
