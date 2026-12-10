import type { MetadataRoute } from "next";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/site";

// Installable PWA manifest (served at /manifest.webmanifest and linked automatically). Icons are the existing set in public/.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${SITE_NAME} | Infrastructure Monitoring`,
    short_name: SITE_NAME,
    description: SITE_TAGLINE,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: "#1C503E",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    shortcuts: [
      { name: "Incidents", short_name: "Incidents", url: "/incidents", icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Servers", short_name: "Servers", url: "/", icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
