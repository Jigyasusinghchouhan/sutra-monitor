import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/about", "/features", "/docs", "/open-source", "/security", "/contact", "/privacy", "/terms", "/status"],
        disallow: [
          "/api/", "/login", "/change-password", "/servers", "/agents", "/incidents", "/notifications",
          "/configuration", "/profile", "/reports", "/websites", "/checks", "/celery-workers", "/tv",
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
