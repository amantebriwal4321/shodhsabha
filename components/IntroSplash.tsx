"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { COUNCIL } from "@/lib/agents";
import { INTRO_STORAGE_KEY } from "@/components/introBoot";

const ORBIT = 34;
const PLAY_MS = 2000;
const FADE_MS = 420;
const SKIP_MS = 160;
const REDUCE_PLAY_MS = 520;
const REDUCE_FADE_MS = 80;

const SEATS = COUNCIL.map((agent, index) => {
  const angle = ((-90 + index * 60) * Math.PI) / 180;
  const ox = Number(Math.cos(angle).toFixed(4));
  const oy = Number(Math.sin(angle).toFixed(4));
  return {
    agent,
    index,
    left: `${(50 + ox * ORBIT).toFixed(3)}%`,
    top: `${(50 + oy * ORBIT).toFixed(3)}%`,
    ox,
    oy,
  };
});

type Phase = "play" | "out" | "gone";

export function IntroSplash() {
  const [phase, setPhase] = useState<Phase>("play");
  const [fast, setFast] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<() => void>(() => {});
  // Survives Strict Mode's extra effect pass. The first pass writes the session
  // flag; without this, the second pass would treat the splash as already seen.
  const playedRef = useRef(false);

  useLayoutEffect(() => {
    const timers: number[] = [];
    let reduce = false;
    let force = false;
    let seen = false;

    try {
      reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      reduce = false;
    }

    try {
      force = new URLSearchParams(window.location.search).get("intro") === "1";
      seen = window.sessionStorage.getItem(INTRO_STORAGE_KEY) === "1";
    } catch {
      seen = false;
    }

    if (!force && seen && !playedRef.current) {
      setPhase("gone");
      return;
    }

    playedRef.current = true;
    document.documentElement.removeAttribute("data-intro");
    try {
      window.sessionStorage.setItem(INTRO_STORAGE_KEY, "1");
    } catch {
      /* Private mode can block storage. The splash still plays once. */
    }

    const playMs = reduce ? REDUCE_PLAY_MS : PLAY_MS;
    const fadeMs = reduce ? REDUCE_FADE_MS : FADE_MS;
    let closed = false;

    const clearTimers = () => {
      for (const id of timers) window.clearTimeout(id);
      timers.length = 0;
    };

    const releaseInput = () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("wheel", blockScroll);
      window.removeEventListener("touchmove", blockScroll);
    };

    function close(ms: number) {
      if (closed) return;
      closed = true;
      releaseInput();
      clearTimers();
      if (ms <= SKIP_MS) setFast(true);
      setPhase("out");
      timers.push(window.setTimeout(() => setPhase("gone"), ms));
    }

    function onKey(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      close(reduce ? 0 : SKIP_MS);
    }

    function onPointer(event: PointerEvent) {
      event.preventDefault();
      event.stopPropagation();
      close(reduce ? 0 : SKIP_MS);
    }

    function blockScroll(event: Event) {
      event.preventDefault();
    }

    skipRef.current = () => close(reduce ? 0 : SKIP_MS);
    timers.push(window.setTimeout(() => close(fadeMs), playMs));
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("wheel", blockScroll, { passive: false });
    window.addEventListener("touchmove", blockScroll, { passive: false });
    rootRef.current?.focus({ preventScroll: true });

    return () => {
      closed = true;
      clearTimers();
      releaseInput();
      skipRef.current = () => {};
    };
  }, []);

  if (phase === "gone") return null;

  const className = ["intro-splash", phase === "out" ? "is-out" : "", fast ? "is-fast" : ""].filter(Boolean).join(" ");

  return (
    <div
      ref={rootRef}
      className={className}
      data-testid="intro-splash"
      role="dialog"
      aria-modal="true"
      aria-label="ShodhSabha. A research council that only says what it can prove. Click or press any key to skip."
      tabIndex={-1}
      onPointerDown={(event) => {
        event.preventDefault();
        skipRef.current();
      }}
    >
      <div className="intro-vignette" aria-hidden="true" />
      <div className="intro-stage" aria-hidden="true">
        <div className="intro-glow" />
        <svg className="intro-ring" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="intro-ring-gold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--saffron)" stopOpacity="0.45" />
              <stop offset="50%" stopColor="var(--gold)" stopOpacity="1" />
              <stop offset="100%" stopColor="var(--saffron)" stopOpacity="0.45" />
            </linearGradient>
          </defs>
          <circle className="intro-ring-path" cx="50" cy="50" r={ORBIT} pathLength="1" transform="rotate(-90 50 50)" stroke="url(#intro-ring-gold)" />
        </svg>
        <ul className="intro-seats">
          {SEATS.map(({ agent, index, left, top, ox, oy }) => (
            <li
              key={agent.id}
              className="intro-seat"
              data-testid={`intro-seat-${agent.id}`}
              style={{
                left,
                top,
                ["--i" as string]: index,
                ["--seat" as string]: agent.color,
                ["--ox" as string]: ox,
                ["--oy" as string]: oy,
              }}
            >
              <span className="intro-orb" />
              <span className="intro-name">{agent.hindi}</span>
            </li>
          ))}
        </ul>
        <div className="intro-copy">
          <span className="intro-flame-wrap" aria-hidden="true">
            <span className="intro-flame" />
          </span>
          <p className="intro-word" data-testid="intro-wordmark">
            ShodhSabha
          </p>
          <p className="intro-deva" lang="hi">
            शोध सभा
          </p>
          <p className="intro-tag">A research council that only says what it can prove.</p>
        </div>
      </div>
      <p className="intro-hint">Click or press any key to skip</p>
    </div>
  );
}
