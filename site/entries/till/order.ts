import { context } from "../../server/env.js";
import { makeOrder } from "../../server/till.js";

export async function POST(request: Request): Promise<Response> {
  return makeOrder(request, await context());
}
