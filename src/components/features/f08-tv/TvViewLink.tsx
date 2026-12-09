"use client";

import "./f08-link.css";
import Link from "next/link";
import { Tv } from "lucide-react";

/** F08: the Topbar's "TV view" link (icon + label) to the full-screen NOC view at /tv. */
export function TvViewLink() {
  return (
    <Link href="/tv" className="live-pill f08-tv-link" title="Open the full-screen TV / NOC view" aria-label="TV view">
      <Tv className="f08-tv-link-icon" aria-hidden="true" />
      <span className="f08-tv-link-label">TV view</span>
    </Link>
  );
}
