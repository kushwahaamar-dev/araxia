import { context } from "../server/env.js";
import { getMessage, putMessage } from "../server/mailbox.js";

export async function GET(request: Request): Promise<Response> {
  return getMessage(request, await context());
}

export async function PUT(request: Request): Promise<Response> {
  return putMessage(request, await context());
}
