import { context } from "../../server/env.js";
import { startVisit } from "../../server/till.js";

export async function POST(request: Request): Promise<Response> {
  return startVisit(request, await context());
}
