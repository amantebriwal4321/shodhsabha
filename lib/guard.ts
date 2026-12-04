type Bucket = { count: number; reset: number };

export type Gate = { ok: true; release: () => void } | { ok: false; reason: "rate" | "busy" };

export function createGuard(limit = 12, windowMs = 60_000, maxFlight = 4) {
  const buckets = new Map<string, Bucket>();
  let inFlight = 0;

  function takeSlot(ip: string, now = Date.now()): Gate {
    const key = ip || "local";
    const current = buckets.get(key);
    if (!current || now > current.reset) {
      buckets.set(key, { count: 1, reset: now + windowMs });
    } else if (current.count >= limit) {
      return { ok: false, reason: "rate" };
    } else {
      current.count += 1;
    }
    if (inFlight >= maxFlight) return { ok: false, reason: "busy" };
    inFlight += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
      },
    };
  }

  return { takeSlot };
}

export const guard = createGuard();

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const first = forwarded.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip")?.trim() || "local";
}

export function cleanQuestion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const question = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  if (question.length < 3 || question.length > 500) return null;
  return question;
}
