import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { emailDomainMessage, isAllowedEmail } from "@/lib/email-domain";

export const runtime = "nodejs";

const ROLES = ["admin", "viewer", "tv"] as const;

export async function GET() {
  const authz = await authorize("users:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;

  const result = await db.query(
    `SELECT id, email, role, is_active AS "isActive", must_change_password AS "mustChangePassword", created_at AS "createdAt", updated_at AS "updatedAt"
     FROM admins WHERE email NOT LIKE '%@kiosk.invalid' ORDER BY created_at ASC`,
  );
  return NextResponse.json({ admins: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("users:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const role = ROLES.includes(body?.role) ? body.role : "viewer";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "A valid email is required." }, { status: 400 });
  if (!isAllowedEmail(email)) return NextResponse.json({ error: emailDomainMessage() }, { status: 400 });
  if (password.length < 12) return NextResponse.json({ error: "Password must be at least 12 characters." }, { status: 400 });

  const passwordHash = await hashPassword(password);
  try {
    const result = await db.query(
      `INSERT INTO admins (email, password_hash, role, created_by, must_change_password)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id, email, role, is_active AS "isActive", must_change_password AS "mustChangePassword", created_at AS "createdAt", updated_at AS "updatedAt"`,
      [email, passwordHash, role, admin.id],
    );
    await logAudit({ actorId: admin.id, action: "admin.create", targetType: "admin", targetId: result.rows[0].id, detail: { email, role } });
    return NextResponse.json({ admin: result.rows[0] }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "23505") {
      return NextResponse.json({ error: "A user with that email already exists." }, { status: 409 });
    }
    throw error;
  }
}
