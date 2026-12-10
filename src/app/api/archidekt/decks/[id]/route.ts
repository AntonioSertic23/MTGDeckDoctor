import { z } from "zod";
import { archidektErrorResponse, getDeck } from "@/lib/archidekt/server";

export const maxDuration = 30;

const idSchema = z.coerce.number().int().positive();

/** One public Archidekt deck, trimmed to what the importer needs. */
export async function GET(_request: Request, ctx: RouteContext<"/api/archidekt/decks/[id]">) {
  const parsed = idSchema.safeParse((await ctx.params).id);
  if (!parsed.success) {
    return Response.json({ error: "Invalid Archidekt deck id." }, { status: 400 });
  }

  try {
    return Response.json({ deck: await getDeck(parsed.data) });
  } catch (error) {
    return archidektErrorResponse(error);
  }
}
