import type { Metadata } from "next";
import { TvScreen } from "@/components/features/f08-tv/TvScreen";

export const metadata: Metadata = {
  title: "TV view · Sutra",
};

export default function TvPage() {
  return <TvScreen />;
}
