import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { hashSession, sessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookie)?.value;
  if (token) await db.query("DELETE FROM admin_sessions WHERE session_hash = $1", [hashSession(token)]);
  const response = NextResponse.json({ loggedOut: true });
  response.cookies.delete(sessionCookie);
  return response;
}
