import { normalize } from "./text";
import type { Brief, SabhaEvent } from "./types";

export type CacheEntry = {
  at: number;
  brief: Brief;
  events: SabhaEvent[];
};

const TTL_MS = 30 * 60 * 1000;
const MAX = 32;
const store = new Map<string, CacheEntry>();

export function cacheKey(question: string): string {
  return normalize(question).replace(/[?!.]+/g, "").trim();
}

export function readCache(question: string, now = Date.now()): CacheEntry | null {
  const key = cacheKey(question);
  const hit = store.get(key);
  if (!hit) return null;
  if (now - hit.at > TTL_MS) {
    store.delete(key);
    return null;
  }
  store.delete(key);
  store.set(key, hit);
  return hit;
}

export function writeCache(question: string, brief: Brief, events: SabhaEvent[], now = Date.now()): void {
  if (brief.mode === "demo") return;
  if (!brief.citations.length) return;
  const key = cacheKey(question);
  if (!key) return;
  store.set(key, { at: now, brief, events });
  while (store.size > MAX) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

export function clearCache(): void {
  store.clear();
}
