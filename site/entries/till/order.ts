import { serve } from "../../server/env.js";
import { makeOrder } from "../../server/till.js";

export function POST(request: Request): Promise<Response> {
  return serve(request, makeOrder);
}
