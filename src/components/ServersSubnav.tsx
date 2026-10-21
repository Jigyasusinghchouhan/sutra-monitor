"use client";

import { TabBar } from "./TabBar";

export function ServersSubnav({ active }: { active: "list" | "config" }) {
  return <TabBar label="Servers sections" active={active} tabs={[{ id: "list", label: "Server List", href: "/servers" }, { id: "config", label: "Configuration", href: "/servers/configuration" }]} />;
}
