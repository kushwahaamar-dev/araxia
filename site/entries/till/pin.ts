import { context } from "../../server/env.js";
import { pinKey } from "../../server/till.js";

export async function POST(request: Request): Promise<Response> {
  return pinKey(request, await context());
}
