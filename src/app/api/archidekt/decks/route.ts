import { z } from "zod";
import { archidektErrorResponse, listUserDecks } from "@/lib/archidekt/server";

export const maxDuration = 30;

const usernameSchema = z.string().regex(/^[\w.-]{1,64}$/);

/** Public decks of an Archidekt user: `GET /api/archidekt/decks?username=…`. */
export async function GET(request: Request) {
  const parsed = usernameSchema.safeParse(new URL(request.url).searchParams.get("username")?.trim());
  if (!parsed.success) {
    return Response.json({ error: "Enter a valid Archidekt username." }, { status: 400 });
  }

  try {
    return Response.json({ decks: await listUserDecks(parsed.data) });
  } catch (error) {
    return archidektErrorResponse(error);
  }
}
