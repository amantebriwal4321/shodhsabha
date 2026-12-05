import { SPONSOR_STATE_LABEL } from "@/lib/sponsor-layer";
import type { SponsorNote, SponsorTrailEntry } from "@/lib/types";

const NAME: Record<SponsorNote["sponsor"], string> = {
  lyzr: "Lyzr",
  band: "BAND",
  finch: "Finch",
  agent37: "Agent37",
  adal: "AdaL",
};

export function SponsorStrip({ trail }: { trail: SponsorTrailEntry[] }) {
  return (
    <section className="sponsors" aria-label="Sponsors" data-testid="sponsor-layer">
      <div className="sponsors-head">
        <h2>Sponsors</h2>
        <p>Who sits where, and whether this run actually used them.</p>
      </div>
      <ul className="sponsor-grid">
        {trail.map((entry) => (
          <li key={entry.id} className={`sponsor-card state-${entry.state}`} data-testid={`sponsor-${entry.id}`} data-state={entry.state}>
            <header>
              <h3>{entry.name}</h3>
              <span className={`sp-pill ${entry.state}`}>{SPONSOR_STATE_LABEL[entry.state]}</span>
            </header>
            <p className="sp-role">{entry.role}</p>
            <p className="sp-where">
              {entry.stagesLabel} · {entry.seatsLabel}
            </p>
            <p className="sp-why">{entry.why}</p>
            {entry.when ? <p className="sp-when">This run: {entry.when}</p> : null}
            <p className="sp-detail">{entry.detail}</p>
            <p className="sp-env">{entry.env}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SponsorTick({ note }: { note: SponsorNote }) {
  const state = note.state === "skipped" ? "off" : note.state;
  if (state === "off" || state === "ready") return null;
  return (
    <p className="sponsor-tick" data-testid={`tick-${note.sponsor}`}>
      <span className={`sp-pill ${state}`}>{SPONSOR_STATE_LABEL[state]}</span>
      <span>
        {NAME[note.sponsor]}. {note.detail}
      </span>
    </p>
  );
}

export function sponsorMark(sponsor: SponsorNote["sponsor"]): string {
  return NAME[sponsor];
}
