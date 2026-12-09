import { describe, expect, it } from "vitest";
import { fleetMood, moodScore, type MoodInput } from "../src/lib/fleet-mood";

const base: MoodInput = { loaded: true, servers: 5, unhealthyServers: 0, openIncidents: 0, criticalIncidents: 0, failingChecks: 0, agentsOffline: 0, agentsStale: 0, websitesDown: 0, websitesTotal: 10, celeryDown: 0, monitoringOk: true };
const m = (o: Partial<MoodInput>) => fleetMood({ ...base, ...o });

describe("fleet mood", () => {
  it("is happy only with real data and nothing wrong", () => {
    expect(m({}).level).toBe("happy");
    expect(m({}).emoji).toBe("😄");
  });
  it("never smiles without data, or when monitoring is degraded, or website status is unknown", () => {
    expect(m({ loaded: false }).level).toBe("nodata");
    expect(m({ servers: 0, websitesTotal: 0 }).level).toBe("nodata");
    expect(m({ monitoringOk: false }).level).toBe("unsure");
    expect(m({ websitesDown: null }).level).toBe("unsure");
    expect(m({ celeryDown: null }).level).toBe("unsure");
  });
  it("gets sadder as the number of problems grows", () => {
    const order = ["happy", "fine", "worried", "distressed", "crisis", "meltdown"];
    const levels = [0, 2, 6, 12, 20, 40].map((n) => m({ failingChecks: n }).level);
    expect(levels).toEqual(order);
  });
  it("critical things weigh more than noise", () => {
    expect(moodScore({ ...base, criticalIncidents: 1 })).toBeGreaterThan(moodScore({ ...base, failingChecks: 1 }));
    expect(m({ unhealthyServers: 3 }).level).toBe("distressed");
  });
  it("explains itself with the real counts", () => {
    expect(m({ unhealthyServers: 2, failingChecks: 5, websitesDown: 1 }).reasons).toEqual(["2 unhealthy servers", "1 website down", "5 failing checks"]);
  });
  it("websites and Celery being down make it sad, and are named", () => {
    expect(m({ websitesDown: 2, celeryDown: 1 }).level).toBe("worried");
    expect(m({ websitesDown: 2, celeryDown: 1 }).reasons).toEqual(["2 websites down", "1 Celery instance down"]);
  });
  it("tone follows severity", () => {
    expect(m({}).tone).toBe("good");
    expect(m({ failingChecks: 2 }).tone).toBe("warning");
    expect(m({ failingChecks: 12 }).tone).toBe("critical");
  });
});
