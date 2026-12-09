import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { discoverInstances, fetchMetrics } from "@/lib/aws-service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;

  const body = await request.json().catch(() => null);
  // Region names come from the client: accept only well-formed AWS region ids, de-duplicated and capped, so a
  // viewer cannot make the server fan out arbitrary AWS API calls.
  const regions: string[] = Array.isArray(body?.regions)
    ? [...new Set<string>(body.regions.filter((r: unknown): r is string => typeof r === "string" && /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(r)))].slice(0, 8)
    : [];

  if (regions.length === 0) {
    return NextResponse.json({ ec2Instances: [], rdsInstances: [], lastUpdated: Date.now() });
  }

  try {
    const discoveryPromises = regions.map((region) => discoverInstances(region));
    const allDiscovered = (await Promise.all(discoveryPromises)).flat();

    const metricsPromises = regions.map(async (region) => {
      const regionalInstances = allDiscovered.filter((i) => i.region === region);
      return fetchMetrics(region, regionalInstances).catch((e) => {
        console.error(`Metric fetch error for ${region}:`, e);
        return regionalInstances;
      });
    });

    const allUpdated = (await Promise.all(metricsPromises)).flat();

    return NextResponse.json({
      ec2Instances: allUpdated.filter((i) => i.type === "ec2"),
      rdsInstances: allUpdated.filter((i) => i.type === "rds"),
      lastUpdated: Date.now(),
    });
  } catch (error) {
    console.error("AWS sync failed:", error);
    return NextResponse.json({ error: "AWS sync failed." }, { status: 500 });
  }
}
