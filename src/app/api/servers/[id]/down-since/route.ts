import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { fetchDownSince } from "@/lib/features/f03-downfor-query";

export const runtime = "nodejs";

/** F03: `{ [checkId]: iso }` — start of the current failing streak for each currently failing check of one server. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  return ok(await fetchDownSince(id));
}
