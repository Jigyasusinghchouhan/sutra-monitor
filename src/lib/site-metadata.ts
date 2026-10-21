import type { Metadata } from "next";
import { SITE_NAME, absoluteUrl } from "@/lib/site";

/** Per-page metadata: unique title/description, canonical on the production domain, Open Graph. */
export function pageMetadata(title: string, description: string, path: string): Metadata {
  return {
    title,
    description,
    alternates: { canonical: absoluteUrl(path) },
    openGraph: { title: `${title} | ${SITE_NAME}`, description, url: absoluteUrl(path), siteName: SITE_NAME, type: "website" },
  };
}
