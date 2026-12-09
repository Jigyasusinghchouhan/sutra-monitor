import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const ROLES = ["admin", "viewer", "tv"] as const;

async function requireAdmin() {
  return authorize("users:manage");
}

async function countActiveAdmins(excludingId?: string) {
  const result = await db.query(
    `SELECT count(*)::int AS count FROM admins WHERE role = 'admin' AND is_active = true AND id <> COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [excludingId ?? null],
  );
  return result.rows[0].count as number;
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await params;

  const body = await request.json().catch(() => null);
  const updates: string[] = [];
  const values: unknown[] = [id];
  const changed: Record<string, unknown> = {};

  if (body?.role !== undefined) {
    if (!ROLES.includes(body.role)) return NextResponse.json({ error: "Invalid role." }, { status: 400 });
    if (id === auth.admin.id && body.role !== "admin" && (await countActiveAdmins(id)) === 0) {
      return NextResponse.json({ error: "Can't demote the last remaining admin." }, { status: 400 });
    }
    values.push(body.role);
    updates.push(`role = $${values.length}`);
    changed.role = body.role;
  }

  if (body?.isActive !== undefined) {
    const isActive = Boolean(body.isActive);
    if (!isActive && id === auth.admin.id) return NextResponse.json({ error: "You can't disable your own account." }, { status: 400 });
    if (!isActive && (await countActiveAdmins(id)) === 0) return NextResponse.json({ error: "Can't disable the last remaining admin." }, { status: 400 });
    values.push(isActive);
    updates.push(`is_active = $${values.length}`);
    changed.isActive = isActive;
  }

  if (typeof body?.password === "string" && body.password.length > 0) {
    if (body.password.length < 12) return NextResponse.json({ error: "Password must be at least 12 characters." }, { status: 400 });
    const passwordHash = await hashPassword(body.password);
    values.push(passwordHash);
    updates.push(`password_hash = $${values.length}`, "must_change_password = true");
    // A forced reset invalidates that user's existing sessions.
    await db.query("DELETE FROM admin_sessions WHERE admin_id = $1", [id]);
    changed.passwordReset = true;
  }

  if (updates.length === 0) return NextResponse.json({ error: "Nothing to update." }, { status: 400 });

  const result = await db.query(
    `UPDATE admins SET ${updates.join(", ")}, updated_at = now() WHERE id = $1
     RETURNING id, email, role, is_active AS "isActive", must_change_password AS "mustChangePassword", created_at AS "createdAt", updated_at AS "updatedAt"`,
    values,
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "User not found." }, { status: 404 });
  await logAudit({ actorId: auth.admin.id, action: "admin.update", targetType: "admin", targetId: id, detail: changed });
  return NextResponse.json({ admin: result.rows[0] });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await params;

  if (id === auth.admin.id) return NextResponse.json({ error: "You can't delete your own account." }, { status: 400 });
  const target = await db.query("SELECT email, role, is_active FROM admins WHERE id = $1", [id]);
  if (target.rowCount !== 1) return NextResponse.json({ error: "User not found." }, { status: 404 });
  if (target.rows[0].role === "admin" && target.rows[0].is_active && (await countActiveAdmins(id)) === 0) {
    return NextResponse.json({ error: "Can't delete the last remaining admin." }, { status: 400 });
  }

  await db.query("DELETE FROM admin_sessions WHERE admin_id = $1", [id]);
  try {
    await db.query("DELETE FROM admins WHERE id = $1", [id]);
  } catch (error) {
    // The audit trail is append-only and references its actor: a user with history cannot be erased.
    if ((error as { code?: string }).code === "23503") return NextResponse.json({ error: "This user has audit history and can't be deleted. Disable the account instead." }, { status: 409 });
    throw error;
  }
  await logAudit({ actorId: auth.admin.id, action: "admin.delete", targetType: "admin", targetId: id, detail: { email: target.rows[0].email } });
  return NextResponse.json({ deleted: true });
}
