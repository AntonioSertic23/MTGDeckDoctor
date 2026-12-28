import { z } from "zod";
import { archidektErrorResponse, getFolderNames } from "@/lib/archidekt/server";

export const maxDuration = 30;

const idsSchema = z.array(z.coerce.number().int().positive()).min(1).max(100);

/** Names of Archidekt folders: `GET /api/archidekt/folders?ids=1,2,3`. Root folders map to null; failed ones are missing. */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("ids") ?? "";
  const parsed = idsSchema.safeParse(raw.split(",").filter(Boolean));
  if (!parsed.success) {
    return Response.json({ error: "Expected ?ids= with 1–100 folder ids." }, { status: 400 });
  }

  try {
    return Response.json({ names: await getFolderNames(parsed.data) });
  } catch (error) {
    return archidektErrorResponse(error);
  }
}
