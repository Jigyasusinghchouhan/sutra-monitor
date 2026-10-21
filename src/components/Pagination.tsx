"use client";

import { IconChevronLeft, IconChevronRight } from "@/components/icons";
import { PAGE_SIZE_OPTIONS } from "@/lib/usePagination";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

export function Pagination({
  page,
  setPage,
  pageSize,
  setPageSize,
  pageCount,
  totalItems,
}: {
  page: number;
  setPage: (p: number) => void;
  pageSize: number;
  setPageSize: (s: number) => void;
  pageCount: number;
  totalItems: number;
}) {
  if (totalItems === 0) return null;
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, totalItems);

  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 4px", flexWrap: "wrap" }}>
      <div className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
        Showing {start}&ndash;{end} of {totalItems}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <NativeSelect style={{ width: 112, fontSize: 11.5 }} value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
          {PAGE_SIZE_OPTIONS.map((size) => <NativeSelectOption key={size} value={size}>{size} / page</NativeSelectOption>)}
        </NativeSelect>
        <Button variant="secondary" size="sm" onClick={() => setPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
          <IconChevronLeft className="icon-svg" style={{ height: 12, width: 12 }} />
        </Button>
        <span className="mono" style={{ fontSize: 11.5, minWidth: 60, textAlign: "center" }}>Page {page} / {pageCount}</span>
        <Button variant="secondary" size="sm" onClick={() => setPage(page + 1)} disabled={page >= pageCount} aria-label="Next page">
          <IconChevronRight className="icon-svg" style={{ height: 12, width: 12 }} />
        </Button>
      </div>
    </div>
  );
}
