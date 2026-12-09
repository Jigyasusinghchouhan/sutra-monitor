import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { emailDomainMessage, isAllowedEmail } from "@/lib/email-domain";

export const runtime = "nodejs";

/**
 * One-time creation of the very first administrator. Closed by default:
 *  - disabled (404) unless MONITOR_BOOTSTRAP_TOKEN is set in the environment, so a deployed instance
 *    that has its admin cannot be re-opened by an unauthenticated caller;
 *  - requires that token in the x-bootstrap-token header;
 *  - the insert itself is conditional on "no admin exists", so two simultaneous calls cannot both win.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.MONITOR_BOOTSTRAP_TOKEN;
  if (!expected || expected.length < 24) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const provided = request.headers.get("x-bootstrap-token") ?? "";
  const a = Buffer.from(provided); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ error: "Forbidden." }, { status: 403 });

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || password.length < 12) return NextResponse.json({ error: "Use an email and a password of at least 12 characters." }, { status: 400 });
  if (!isAllowedEmail(email)) return NextResponse.json({ error: emailDomainMessage() }, { status: 400 });

  const created = await db.query(
    "INSERT INTO admins (email, password_hash) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM admins) RETURNING id",
    [email, await hashPassword(password)],
  );
  if (created.rowCount !== 1) return NextResponse.json({ error: "Administrator already exists." }, { status: 409 });
  await logAudit({ actorId: created.rows[0].id, action: "auth.bootstrap", targetType: "admin", targetId: created.rows[0].id });
  return NextResponse.json({ created: true }, { status: 201 });
}
