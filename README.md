# ShodhSabha

A research council. You ask one question, six agents split the work and argue in the open, and a scribe writes a short brief where every quote has been matched against the page it came from.

Live: https://shodhsabha.vercel.app

Built for Homingo Hack Days, Agents track. Problem statement: a research agent that reads sources, compares them and writes a short, cited brief.

## What it does

1. You type a question.
2. Mukhiya (planner) splits it into lines of inquiry.
3. Khabari (web scout) and Pathaka (paper scout) fetch real pages and papers in parallel.
4. Sangshayi (skeptic) challenges claims that do not answer the question.
5. Pramanika (fact-checker) is plain code. A quote survives only if it is a substring of the fetched text.
6. Lekhaka (scribe) writes the brief, using only surviving quotes, with a confidence score, open questions and citations that open.

Export is Markdown or PDF.

## The six agents

- **Mukhiya, Planner**: Plans the search, assigns scouts; LLM
- **Khabari, Web Scout**: Web pages and encyclopedia; Wikipedia API, DuckDuckGo
- **Pathaka, Paper Scout**: Papers and abstracts; arXiv, OpenAlex, Europe PMC, Crossref
- **Sangshayi, Skeptic**: Flags weak or off topic claims; LLM plus local rules
- **Pramanika, Fact-checker**: Verifies each quote; Code, no model
- **Lekhaka, Scribe**: Writes the answer from verified claims; LLM, with an extractive fallback

Agents talk through typed messages (`task`, `finding`, `challenge`, `verdict`, `brief`) with `messageId`, `contextId`, `taskId`, `from` and `to`. The sabha thread in the UI is that stream.

## Architecture

```mermaid
flowchart TD
  user[Question] --> api[POST /api/sabha, SSE stream]
  api --> planner[Mukhiya, planner]
  api --> gather[Source gather, parallel]
  gather --> wiki[Wikipedia]
  gather --> ddg[DuckDuckGo]
  gather --> arxiv[arXiv]
  gather --> oa[OpenAlex]
  gather -. thin results .-> fb[Europe PMC and Crossref]
  planner --> web[Khabari, web scout]
  planner --> paper[Pathaka, paper scout]
  wiki --> web
  ddg --> web
  arxiv --> paper
  oa --> paper
  fb --> paper
  web --> skeptic[Sangshayi, skeptic]
  paper --> skeptic
  skeptic --> checker[Pramanika, quote check in code]
  checker --> scribe[Lekhaka, scribe]
  scribe --> brief[Brief, score, citations]
  brief --> export[Markdown and PDF]
```

Stack: Next.js 15, React 19, a Groq model for the reasoning seats, pdf-lib for the PDF. The browser reads a server sent event stream, so each agent's message and status shows up as it happens.

## Safety

The brief is built so a model cannot talk its way past the sources.

- **Code verified quotes.** Every excerpt is checked as a substring of the fetched text. Rejected quotes are shown with a red badge and kept out of the answer.
- **No invented numbers.** Numbers in model prose must appear in the fetched packet or the figure is dropped and the score is cut.
- **Source limits.** At most 4 web and 4 paper sources per run, excerpts capped near 400 characters, question capped at 500 characters.
- **Timeouts.** Each source call times out in 9 to 20 seconds with one retry. Each model call times out in 16 seconds. The whole run has a time budget under the 60 second function limit.
- **Fallbacks.** If a model call fails or the budget runs out, the seat falls back to code written text. If arXiv and OpenAlex are thin, Europe PMC and Crossref are tried. If nothing relevant is found, the brief says so and the confidence stays near the floor instead of guessing.
- **Model failover.** The Groq model id is configurable, with a list of known live models as backup, so a retired model does not break the app.
- **No hidden side effects.** The agent only reads public pages. It sends no email, posts nothing and spends nothing.

## How quality is measured

Confidence is the share of quotes that matched the fetched text, weighted by status (verified 1, partial 0.45, rejected 0). It is then reduced when fewer than two quotes are verified, when the sources barely overlap the question's words, or when the model mentioned figures that are not in the packet. It is capped at 90. It is not a probability that the answer is right. It is a measure of how much of the brief you can trace back to a real page.

`npm test` covers the quote check, the excerpt selection, the parsers and the brief renderer.

## Run it

```bash
git clone https://github.com/amantebriwal4321/shodhsabha.git
cd shodhsabha
npm install
cp .env.example .env.local   # add GROQ_API_KEY, or leave it empty
npm run dev
```

Open http://localhost:3000.

```bash
npm test
npm run build
```

## Environment

All optional. With no key the app replays three recorded runs and gathers sources live for anything else, then writes an extractive brief.

- **`GROQ_API_KEY`**: Reasoning seats. Free tier works.
- **`GROQ_MODEL`**: Defaults to `openai/gpt-oss-120b`, then `openai/gpt-oss-20b`.
- **`OPENAI_API_KEY`, `GEMINI_API_KEY`**: Other brains, if you prefer them.
- **`LYZR_API_KEY`, `LYZR_AGENT_ID`**: Optional Lyzr brain. Hidden from the UI unless configured.
- **`OPENALEX_API_KEY`**: Optional. Raises the OpenAlex budget.

Sponsor adapters from an earlier hackathon (BAND mirror, Finch runtime, Agent37, AdaL) are still in the repo and stay off unless their keys are set. See `docs/SPONSORS.md`.

## Layout

- `lib/council.ts` runs recorded, keyless and live sessions.
- `lib/sources.ts` fetches and ranks sources, with fallbacks.
- `lib/verify.ts` is the fact checker and the confidence score.
- `lib/llm.ts` has the model adapters.
- `components/SabhaApp.tsx` is the UI.
- `data/demos` holds three recorded runs.
