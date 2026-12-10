-- Widen the OS families a server can be: BSD (FreeBSD/OpenBSD/NetBSD/DragonFly), legacy Unix (Solaris, illumos, AIX),
-- embedded/IoT (OpenWrt routers, single-board computers) and network devices (agentless, polled over SNMP/ICMP).
-- Rollback: restore the 060 constraint (only valid while no row uses the new values).
ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_os_family_check;
ALTER TABLE servers ADD CONSTRAINT servers_os_family_check CHECK (os_family IS NULL OR os_family IN ('linux', 'windows', 'macos', 'docker', 'bsd', 'unix', 'embedded', 'network'));
