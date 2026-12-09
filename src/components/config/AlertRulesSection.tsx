"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { EmptyState } from "@/components/ui";
import { IconShield } from "@/components/icons";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

type Check = { id: string; name: string; checkType: string; severity: string; enabled: boolean; failureThreshold: number; recoveryThreshold: number };

export default function AlertRulesSection() {
  const router = useRouter();
  const [checks, setChecks] = useState<Check[]>([]);
  const [loaded, setLoaded] = useState(false);
  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(checks);

  useEffect(() => {
    const refresh = () => fetch("/api/checks").then((r) => r.json()).then((p: { checks?: Check[] }) => { if (p.checks) setChecks(p.checks); setLoaded(true); }).catch(() => undefined);
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 14 }}><div><h2 style={{ fontSize: 15, margin: 0 }}>Alert rules</h2><p>Every check&apos;s failure/recovery thresholds. Channel settings are on the Notifications tab.</p></div></div>

      <Card style={{ marginBottom: 16 }}>
        <CardHeader><h2>Alert thresholds</h2></CardHeader>
        {loaded && checks.length === 0 ? (
          <CardContent><EmptyState icon={<IconShield className="icon-svg" />} title="No checks yet" body="Alerting is driven by checks — add one to see its threshold here." /></CardContent>
        ) : (
          <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
            <Table variant="Sutra">
              <TableHeader><TableRow><TableHead>Check</TableHead><TableHead>Type</TableHead><TableHead>Fails to alert</TableHead><TableHead>Successes to recover</TableHead><TableHead>Severity</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {pageItems.map((c) => (
                  <TableRow key={c.id} className="clickable" onClick={() => router.push(`/checks/${c.id}`)}>
                    <TableCell><span className="cell-title">{c.name}</span></TableCell>
                    <TableCell>{c.checkType.replaceAll("_", " ")}</TableCell>
                    <TableCell className="mono">{c.failureThreshold}</TableCell>
                    <TableCell className="mono">{c.recoveryThreshold}</TableCell>
                    <TableCell><Badge variant="chip" style={{ textTransform: "capitalize" }}>{c.severity}</Badge></TableCell>
                    <TableCell>{c.enabled ? "Active" : "Disabled"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
          </div>
        )}
      </Card>

    </div>
  );
}
