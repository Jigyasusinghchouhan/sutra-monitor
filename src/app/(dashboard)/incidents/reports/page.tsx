import { redirect } from "next/navigation";

export default function IncidentReportsRedirect() {
  redirect("/incidents?tab=Reports");
}
