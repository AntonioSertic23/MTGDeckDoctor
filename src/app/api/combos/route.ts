import { z } from "zod";
import { ComboLookupError, findDeckCombos } from "@/lib/combos/server";

export const maxDuration = 30;

const cardName = z.string().trim().min(1).max(200);
const bodySchema = z.object({
  commanders: z.array(cardName).max(4).default([]),
  main: z.array(cardName).max(300),
});

/** Combos fully contained in a deck: `POST /api/combos` with card names. */
export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Send { commanders: string[], main: string[] }." }, { status: 400 });
  }

  try {
    return Response.json({ combos: await findDeckCombos(parsed.data.commanders, parsed.data.main) });
  } catch (error) {
    const status = error instanceof ComboLookupError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Combo lookup failed.";
    return Response.json({ error: message }, { status });
  }
}
