import { serve } from "../../server/env.js";
import { pinKey } from "../../server/till.js";

export function POST(request: Request): Promise<Response> {
  return serve(request, pinKey);
}
