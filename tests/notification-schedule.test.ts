import { describe, expect, it } from "vitest";
import { describeSchedule, isValidTimezone, isWithinWorkingHours, localParts, validateSchedule, type NotificationSchedule } from "../apps/worker/src/notification-schedule";
import { suppressedBySchedule } from "../apps/worker/src/notifications";

const IST = (over: Partial<NotificationSchedule> = {}): NotificationSchedule => ({ enabled: true, timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", ...over });
const at = (iso: string) => new Date(iso);
// Mon 2026-10-19 … Sun 2026-10-25. IST = UTC+05:30 (no daylight saving).

describe("working hours: a normal same-day schedule (Mon–Fri 09:00–18:00 IST)", () => {
  it("start is inclusive, end is exclusive", () => {
    expect(isWithinWorkingHours(IST(), at("2026-10-19T03:29:00Z"))).toBe(false);  // Mon 08:59 IST
    expect(isWithinWorkingHours(IST(), at("2026-10-19T03:30:00Z"))).toBe(true);   // Mon 09:00 IST
    expect(isWithinWorkingHours(IST(), at("2026-10-19T12:29:00Z"))).toBe(true);   // Mon 17:59 IST
    expect(isWithinWorkingHours(IST(), at("2026-10-19T12:30:00Z"))).toBe(false);  // Mon 18:00 IST
  });
  it("weekends are outside, weekdays are inside", () => {
    expect(isWithinWorkingHours(IST(), at("2026-10-24T06:00:00Z"))).toBe(false);  // Sat 11:30 IST
    expect(isWithinWorkingHours(IST(), at("2026-10-25T06:00:00Z"))).toBe(false);  // Sun
    expect(isWithinWorkingHours(IST(), at("2026-10-23T06:00:00Z"))).toBe(true);   // Fri 11:30 IST
  });
  it("the same instant can be inside in one timezone and outside in another", () => {
    const instant = at("2026-10-19T03:30:00Z");
    expect(isWithinWorkingHours(IST(), instant)).toBe(true);                       // 09:00 IST
    expect(isWithinWorkingHours(IST({ timezone: "UTC" }), instant)).toBe(false);   // 03:30 UTC
  });
  it("a Saturday-only schedule works", () => {
    expect(isWithinWorkingHours(IST({ days: [6] }), at("2026-10-24T06:00:00Z"))).toBe(true);
    expect(isWithinWorkingHours(IST({ days: [6] }), at("2026-10-23T06:00:00Z"))).toBe(false);
  });
});

describe("working hours: overnight schedules (22:00–07:00, Mon–Fri)", () => {
  const night = IST({ start: "22:00", end: "07:00" });
  it("belongs to the day it starts on", () => {
    expect(isWithinWorkingHours(night, at("2026-10-23T16:30:00Z"))).toBe(true);   // Fri 22:00 IST
    expect(isWithinWorkingHours(night, at("2026-10-24T01:29:00Z"))).toBe(true);   // Sat 06:59 IST: still Friday's period
    expect(isWithinWorkingHours(night, at("2026-10-24T01:30:00Z"))).toBe(false);  // Sat 07:00 IST: ended
    expect(isWithinWorkingHours(night, at("2026-10-24T17:30:00Z"))).toBe(false);  // Sat 23:00 IST: Saturday is not a working day
  });
  it("Monday early morning is not inside (Sunday is not a working day) but Monday night and Tuesday early morning are", () => {
    expect(isWithinWorkingHours(night, at("2026-10-19T00:30:00Z"))).toBe(false);  // Mon 06:00 IST
    expect(isWithinWorkingHours(night, at("2026-10-19T16:30:00Z"))).toBe(true);   // Mon 22:00 IST
    expect(isWithinWorkingHours(night, at("2026-10-19T21:30:00Z"))).toBe(true);   // Tue 03:00 IST
  });
  it("midday is outside an overnight period", () => {
    expect(isWithinWorkingHours(night, at("2026-10-20T06:00:00Z"))).toBe(false);  // Tue 11:30 IST
  });
});

describe("working hours: daylight saving follows the wall clock", () => {
  const london = IST({ timezone: "Europe/London" });
  it("spring: 08:30Z is 08:30 GMT before the change and 09:30 BST after it", () => {
    expect(isWithinWorkingHours(london, at("2026-03-27T08:30:00Z"))).toBe(false); // Fri, GMT
    expect(isWithinWorkingHours(london, at("2026-03-30T08:30:00Z"))).toBe(true);  // Mon, BST
    expect(isWithinWorkingHours(london, at("2026-03-30T17:30:00Z"))).toBe(false); // 18:30 BST
  });
  it("autumn: 08:30Z is 09:30 BST before the change and 08:30 GMT after it", () => {
    expect(isWithinWorkingHours(london, at("2026-10-23T08:30:00Z"))).toBe(true);  // Fri, BST
    expect(isWithinWorkingHours(london, at("2026-10-26T08:30:00Z"))).toBe(false); // Mon, GMT
    expect(isWithinWorkingHours(london, at("2026-10-26T09:00:00Z"))).toBe(true);
  });
  it("reads the local clock correctly", () => {
    expect(localParts(at("2026-10-19T03:30:00Z"), "Asia/Kolkata")).toEqual({ weekday: 1, minutes: 9 * 60 });
    expect(localParts(at("2026-10-19T18:30:00Z"), "Asia/Kolkata")).toEqual({ weekday: 2, minutes: 0 }); // midnight rolls the weekday
  });
});

describe("working hours: disabled or unusable schedules never silence alerts", () => {
  const outside = at("2026-10-24T06:00:00Z"); // Saturday
  it("no schedule, or disabled, means always send", () => {
    expect(isWithinWorkingHours(null, outside)).toBe(true);
    expect(isWithinWorkingHours(undefined, outside)).toBe(true);
    expect(isWithinWorkingHours(IST({ enabled: false }), outside)).toBe(true);
  });
  it("a broken configuration fails open", () => {
    expect(isWithinWorkingHours(IST({ days: [] }), outside)).toBe(true);
    expect(isWithinWorkingHours(IST({ start: "09:00", end: "09:00" }), outside)).toBe(true);
    expect(isWithinWorkingHours(IST({ timezone: "Mars/Olympus" }), outside)).toBe(true);
    expect(isWithinWorkingHours(IST({ start: "9am" }), outside)).toBe(true);
  });
});

describe("validation", () => {
  const good = { enabled: true, timezone: "Asia/Kolkata", days: [5, 1, 1, 3], start: "09:00", end: "18:00" };
  it("accepts a valid schedule and normalises the days", () => {
    const r = validateSchedule(good);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.days).toEqual([1, 3, 5]);
    expect(validateSchedule({ ...good, start: "22:00", end: "07:00" }).ok).toBe(true);
  });
  it("rejects every bad input with a message", () => {
    const bad = (over: Record<string, unknown>) => { const r = validateSchedule({ ...good, ...over }); return r.ok ? [] : r.errors; };
    expect(bad({ enabled: "yes" }).join()).toMatch(/enabled/);
    expect(bad({ timezone: "Mars/Olympus" }).join()).toMatch(/timezone/);
    expect(bad({ timezone: "" }).join()).toMatch(/timezone/);
    expect(bad({ days: [] }).join()).toMatch(/days/);
    expect(bad({ days: [0] }).join()).toMatch(/days/);
    expect(bad({ days: [8] }).join()).toMatch(/days/);
    expect(bad({ days: [1.5] }).join()).toMatch(/days/);
    expect(bad({ days: "mon" }).join()).toMatch(/days/);
    for (const t of ["9:00", "24:00", "09:60", "ab:cd", "", 900]) expect(bad({ start: t }).join()).toMatch(/start/);
    expect(bad({ start: "09:00", end: "09:00" }).join()).toMatch(/differ/);
    expect(validateSchedule(null).ok).toBe(false);
    expect(validateSchedule("nope").ok).toBe(false);
  });
  it("timezone check accepts real zones only", () => {
    expect(isValidTimezone("Asia/Kolkata")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Asia/Nowhere")).toBe(false);
    expect(isValidTimezone(5)).toBe(false);
  });
});

describe("describing a schedule", () => {
  it("is readable", () => {
    expect(describeSchedule(IST())).toBe("Mon–Fri 09:00–18:00 Asia/Kolkata");
    expect(describeSchedule(IST({ days: [1, 3, 5] }))).toBe("Mon, Wed, Fri 09:00–18:00 Asia/Kolkata");
    expect(describeSchedule(IST({ days: [6] }))).toBe("Sat 09:00–18:00 Asia/Kolkata");
  });
});

describe("which notifications the schedule discards", () => {
  const sched = new Map([["srv", IST()]]);
  const sat = at("2026-10-24T06:00:00Z"), mon = at("2026-10-19T04:00:00Z");
  const n = (over: Record<string, unknown> = {}) => ({ serverId: "srv", eventType: "failure" as const, message: null, ...over });
  it("outside working hours every alert event is discarded, critical included", () => {
    for (const eventType of ["failure", "recovery", "reminder", "escalation"] as const) expect(suppressedBySchedule(n({ eventType }), sched, sat), eventType).toBe(true);
  });
  it("inside working hours nothing is discarded", () => {
    for (const eventType of ["failure", "recovery", "reminder", "escalation"] as const) expect(suppressedBySchedule(n({ eventType }), sched, mon), eventType).toBe(false);
  });
  it("exempt: delivery-failure notices, a manual escalation, and servers without a schedule or without a server at all", () => {
    expect(suppressedBySchedule(n({ eventType: "delivery_failure" }), sched, sat)).toBe(false);
    expect(suppressedBySchedule(n({ eventType: "escalation", message: "manual" }), sched, sat)).toBe(false);
    expect(suppressedBySchedule(n({ serverId: "other" }), sched, sat)).toBe(false);
    expect(suppressedBySchedule(n({ serverId: null }), sched, sat)).toBe(false);
  });
});
