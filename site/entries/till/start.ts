import { serve } from "../../server/env.js";
import { startVisit } from "../../server/till.js";

export function POST(request: Request): Promise<Response> {
  return serve(request, startVisit);
}
