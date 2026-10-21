import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/site";

const PAGES = ["/", "/about", "/features", "/docs", "/open-source", "/security", "/contact", "/privacy", "/terms", "/status"];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((p) => ({ url: absoluteUrl(p) || absoluteUrl("/"), changeFrequency: p === "/" ? "weekly" : "monthly", priority: p === "/" ? 1 : 0.6 }));
}
