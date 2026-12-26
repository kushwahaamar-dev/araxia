import { serve } from "../../server/env.js";
import { pay } from "../../server/till.js";

export function POST(request: Request): Promise<Response> {
  return serve(request, pay);
}
