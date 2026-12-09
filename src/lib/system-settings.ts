import { db } from "@/lib/db";

export async function getSetting<T = Record<string, unknown>>(key: string): Promise<{ value: T; updatedAt: string; updatedBy: string | null } | null> {
  const r = await db.query(`SELECT s.value, s.updated_at AS "updatedAt", a.email AS "updatedBy" FROM system_settings s LEFT JOIN admins a ON a.id = s.updated_by WHERE s.key = $1`, [key]);
  return r.rows[0] ?? null;
}

export async function putSetting(key: string, value: unknown, adminId: string) {
  await db.query(
    `INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [key, JSON.stringify(value), adminId],
  );
}
