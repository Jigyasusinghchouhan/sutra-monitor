import { redirect } from "next/navigation";

export default function ReportsRedirect() {
  redirect("/incidents?tab=Reports");
}
