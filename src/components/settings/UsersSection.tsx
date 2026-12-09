"use client";

import { FormEvent, useEffect, useState } from "react";
import { StatusBadge } from "@/components/ui";
import { IconPlus, IconX } from "@/components/icons";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import KioskSection from "@/components/settings/KioskSection";

type AdminUser = { id: string; email: string; role: "admin" | "viewer" | "tv"; isActive: boolean; createdAt: string; updatedAt: string };
type Me = { id: string; email: string; role: "admin" | "viewer" | "tv" };

export default function UsersSection() {
  const [me, setMe] = useState<Me | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"admin" | "viewer" | "tv">("viewer");
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);

  const refresh = () => {
    Promise.all([fetch("/api/auth/me"), fetch("/api/admins")]).then(async ([mr, ur]) => {
      if (mr.ok) { const mp = await mr.json() as { admin: Me }; setMe(mp.admin); }
      if (ur.ok) { const up = await ur.json() as { admins: AdminUser[] }; setUsers(up.admins); }
      else if (ur.status === 403) setError("Only admins can manage users.");
      setLoaded(true);
    }).catch(() => setLoaded(true));
  };

  useEffect(() => { refresh(); }, []);

  const isAdmin = me?.role === "admin";

  async function addUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const response = await fetch("/api/admins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, role }) });
    if (response.ok) {
      setEmail(""); setPassword(""); setRole("viewer"); setShowAdd(false);
      refresh();
    } else {
      const body = await response.json().catch(() => null);
      setError(body?.error ?? "Could not create user.");
    }
  }

  async function toggleActive(user: AdminUser) {
    const response = await fetch(`/api/admins/${user.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isActive: !user.isActive }) });
    if (response.ok) refresh(); else { const b = await response.json().catch(() => null); setError(b?.error ?? "Could not update user."); }
  }

  async function changeRole(user: AdminUser, newRole: "admin" | "viewer" | "tv") {
    const response = await fetch(`/api/admins/${user.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: newRole }) });
    if (response.ok) refresh(); else { const b = await response.json().catch(() => null); setError(b?.error ?? "Could not update role."); }
  }

  function deleteUser(user: AdminUser) {
    setDeleteTarget(user);
  }

  async function confirmDeleteUser() {
    if (!deleteTarget) return;
    const response = await fetch(`/api/admins/${deleteTarget.id}`, { method: "DELETE" });
    if (response.ok) refresh(); else { const b = await response.json().catch(() => null); setError(b?.error ?? "Could not delete user."); }
  }

  async function resetMfa(user: AdminUser) {
    if (!window.confirm(`Reset two-factor authentication for ${user.email}? Their sessions will be signed out.`)) return;
    const response = await fetch(`/api/admins/${user.id}/mfa`, { method: "DELETE" });
    if (response.ok) refresh(); else { const b = await response.json().catch(() => null); setError(b?.error ?? "Could not reset two-factor authentication."); }
  }

  async function submitReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetTarget) return;
    const response = await fetch(`/api/admins/${resetTarget.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: resetPassword }) });
    if (response.ok) { setResetTarget(null); setResetPassword(""); refresh(); }
    else { const b = await response.json().catch(() => null); setError(b?.error ?? "Could not reset password."); }
  }

  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(users);

  if (!loaded) return <Card><CardContent style={{ color: "var(--text-faint)" }}>Loading users…</CardContent></Card>;

  if (!isAdmin) {
    return <Card><CardContent style={{ color: "var(--text-faint)", fontSize: 12.5 }}>{error || "Only admins can manage users. You're signed in as a viewer."}</CardContent></Card>;
  }

  return (
    <>
      <Card>
        <CardHeader>
          <h2>Users ({users.length})</h2>
          <Button variant="primary" size="sm" onClick={() => setShowAdd(true)}><IconPlus className="icon-svg" style={{ height: 13, width: 13 }} />Add user</Button>
        </CardHeader>
        {error && <div style={{ padding: "8px 18px", color: "var(--critical-text)", fontSize: 12 }}>{error}</div>}
        <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
          <Table variant="Sutra">
            <TableHeader><TableRow><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Status</TableHead><TableHead>Created</TableHead><TableHead>Updated</TableHead><TableHead></TableHead></TableRow></TableHeader>
            <TableBody>
              {pageItems.map((u) => (
                <TableRow key={u.id}>
                  <TableCell><span className="cell-title">{u.email}</span>{u.id === me?.id && <Badge variant="chip" style={{ marginLeft: 8 }}>You</Badge>}</TableCell>
                  <TableCell>
                    <NativeSelect style={{ width: 110 }} value={u.role} onChange={(e) => changeRole(u, e.target.value as "admin" | "viewer" | "tv")} disabled={u.id === me?.id}>
                      <NativeSelectOption value="admin">Admin</NativeSelectOption>
                      <NativeSelectOption value="viewer">Viewer</NativeSelectOption>
                      <NativeSelectOption value="tv">TV display</NativeSelectOption>
                    </NativeSelect>
                  </TableCell>
                  <TableCell><StatusBadge status={u.isActive ? "good" : "unknown"} label={u.isActive ? "Active" : "Disabled"} /></TableCell>
                  <TableCell className="mono">{new Date(u.createdAt).toLocaleDateString()}</TableCell>
                  <TableCell className="mono">{new Date(u.updatedAt).toLocaleDateString()}</TableCell>
                  <TableCell>
                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                      <Button variant="secondary" size="sm" onClick={() => setResetTarget(u)}>Reset password</Button>
                      {u.role === "admin" && <Button variant="secondary" size="sm" onClick={() => void resetMfa(u)}>Reset MFA</Button>}
                      <Button variant="secondary" size="sm" onClick={() => toggleActive(u)} disabled={u.id === me?.id}>{u.isActive ? "Disable" : "Enable"}</Button>
                      <Button variant="danger" size="sm" onClick={() => deleteUser(u)} disabled={u.id === me?.id}>Delete</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
        </div>

        {showAdd && (
          <Dialog open onOpenChange={(open) => { if (!open) setShowAdd(false); }}>
            <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
              <form className="modal" onSubmit={addUser}>
                <div className="modal-head"><DialogTitle variant="Sutra">Add user</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setShowAdd(false)}><IconX /></Button></div>
                <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="field"><Label>Email</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
                  <div className="field"><Label>Password</Label><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} required /></div>
                  <div className="field"><Label>Role</Label><NativeSelect value={role} onChange={(e) => setRole(e.target.value as "admin" | "viewer" | "tv")}><NativeSelectOption value="viewer">Viewer</NativeSelectOption><NativeSelectOption value="tv">TV display (TV page only)</NativeSelectOption><NativeSelectOption value="admin">Admin</NativeSelectOption></NativeSelect></div>
                </div>
                <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button><Button variant="primary" type="submit">Create user</Button></div>
              </form>
            </DialogContent>
          </Dialog>
        )}

        {resetTarget && (
          <Dialog open onOpenChange={(open) => { if (!open) setResetTarget(null); }}>
            <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
              <form className="modal" onSubmit={submitReset}>
                <div className="modal-head"><DialogTitle variant="Sutra">Reset password &mdash; {resetTarget.email}</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setResetTarget(null)}><IconX /></Button></div>
                <div className="modal-body">
                  <div className="field"><Label>New password</Label><Input type="password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} minLength={12} required /></div>
                  <p style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 8 }}>This signs that user out everywhere; they&apos;ll need to log in again with the new password.</p>
                </div>
                <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setResetTarget(null)}>Cancel</Button><Button variant="primary" type="submit">Reset password</Button></div>
              </form>
            </DialogContent>
          </Dialog>
        )}

        <ConfirmDialog
          open={deleteTarget !== null}
          title="Delete User"
          description={<>Are you sure you want to delete <strong>{deleteTarget?.email}</strong>? They will be signed out immediately and their access revoked.</>}
          confirmLabel="Delete user"
          confirmVariant="danger"
          onConfirm={confirmDeleteUser}
          onClose={() => setDeleteTarget(null)}
        />
      </Card>
      {isAdmin && <KioskSection />}
    </>
  );
}
