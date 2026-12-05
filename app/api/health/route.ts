import { DEMOS } from "@/lib/demo";
import { detectBrain } from "@/lib/llm";
import { buildSponsorTrail } from "@/lib/sponsor-layer";
import { readSponsorFlags } from "@/lib/sponsors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const flags = await readSponsorFlags("live");
  return Response.json({
    brain: detectBrain(),
    sponsors: {
      lyzr: flags.lyzr,
      band: flags.band,
      finch: flags.finchSigning,
      agent37: flags.agent37,
      adal: flags.adal,
    },
    sponsorTrail: buildSponsorTrail([], flags),
    demos: DEMOS.map((demo) => ({
      id: demo.id,
      question: demo.question,
      blurb: demo.blurb,
    })),
  });
}
