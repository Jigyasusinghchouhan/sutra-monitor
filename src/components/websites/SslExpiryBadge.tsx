"use client";

import type { SslCertificateInfo } from "@/lib/website-streaks";

export type SslExpiryBadgeProps = {
  ssl?: SslCertificateInfo | null;
  compact?: boolean;
  className?: string;
};

function formatExpiryDate(isoOrDateStr: string | null): string {
  if (!isoOrDateStr) return "Unknown";
  try {
    const d = new Date(isoOrDateStr);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return isoOrDateStr;
  }
}

export function SslExpiryBadge({ ssl, compact = false, className }: SslExpiryBadgeProps) {
  if (!ssl) {
    return (
      <span className={`uk-ssl-badge uk-ssl--none ${className ?? ""}`} title="No SSL certificate detected or HTTP only">
        <svg className="uk-ssl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 9.9-1" />
        </svg>
        <span>No SSL</span>
      </span>
    );
  }

  const { validTo, daysRemaining, issuer, expired, expiringSoon, authorized, authorizationError } = ssl;

  let tone: "good" | "warning" | "critical" = "good";
  let label = "";

  if (expired || (daysRemaining !== null && daysRemaining <= 0)) {
    tone = "critical";
    label = "SSL Expired";
  } else if (!authorized) {
    tone = "critical";
    label = "SSL Untrusted";
  } else if (expiringSoon || (daysRemaining !== null && daysRemaining <= 14)) {
    tone = "warning";
    label = `SSL: ${daysRemaining}d left (Soon)`;
  } else if (daysRemaining !== null && daysRemaining <= 30) {
    tone = "warning";
    label = `SSL: ${daysRemaining}d left`;
  } else if (daysRemaining !== null) {
    tone = "good";
    label = compact ? `SSL: ${daysRemaining}d` : `SSL: Valid (${daysRemaining}d)`;
  } else {
    label = "SSL Active";
  }

  const expiryDate = formatExpiryDate(validTo);
  const tooltipParts = [
    expired ? "STATUS: EXPIRED" : !authorized ? `UNTRUSTED: ${authorizationError ?? "Self-signed or invalid"}` : "STATUS: Valid & Trusted",
    daysRemaining !== null ? `Expires in ${daysRemaining} days (${expiryDate})` : `Expires: ${expiryDate}`,
    issuer ? `Issuer: ${issuer}` : null,
  ].filter(Boolean);

  const tooltip = tooltipParts.join("\n");

  return (
    <span className={`uk-ssl-badge uk-ssl--${tone} ${className ?? ""}`} title={tooltip}>
      <svg className="uk-ssl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
      <span className="uk-ssl-label">{label}</span>
      {!compact && issuer && (
        <span className="uk-ssl-issuer" title={`Certificate Authority: ${issuer}`}>
          {issuer}
        </span>
      )}
    </span>
  );
}
