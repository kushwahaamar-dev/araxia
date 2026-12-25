import { context } from "../../server/env.js";
import { pay } from "../../server/till.js";

export async function POST(request: Request): Promise<Response> {
  return pay(request, await context());
}
