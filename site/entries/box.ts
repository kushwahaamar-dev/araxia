import { serve } from "../server/env.js";
import { getMessage, putMessage } from "../server/mailbox.js";

export function GET(request: Request): Promise<Response> {
  return serve(request, getMessage);
}

export function PUT(request: Request): Promise<Response> {
  return serve(request, putMessage);
}
