import { describe, expect, it } from "vitest";
import {
  onCallTimeline, resolveNextOnCall, resolveOnCall, rotationShifts, shiftStart, validateOverrideInput, validateScheduleInput, zonedToUtc,
  type OnCallOverride, type OnCallSchedule,
} from "../apps/worker/src/on-call-rotation";
import { buildIcal, foldLine, icalEscape } from "../src/lib/on-call-ical";
import { validateSteps } from "../src/lib/notification-channels";

const iso = (d: Date) => d.toISOString();
const NY: OnCallSchedule = { timezone: "America/New_York", rotation: "weekly", handoffTime: "09:00", handoffWeekday: 1, anchorDate: "2026-03-02", participants: ["a", "b", "c"] };
const ov = (id: string, userId: string, s: string, e: string, created = "2026-01-01T00:00:00Z"): OnCallOverride => ({ id, userId, startsAt: new Date(s), endsAt: new Date(e), createdAt: new Date(created) });

describe("zonedToUtc", () => {
  it("applies the offset in force on that date", () => {
    expect(iso(zonedToUtc(2026, 1, 15, 9, 0, "America/New_York"))).toBe("2026-01-15T14:00:00.000Z");
    expect(iso(zonedToUtc(2026, 7, 15, 9, 0, "America/New_York"))).toBe("2026-07-15T13:00:00.000Z");
    expect(iso(zonedToUtc(2026, 7, 15, 9, 0, "Asia/Kolkata"))).toBe("2026-07-15T03:30:00.000Z");
  });
  it("a time skipped by spring-forward lands after the gap; an ambiguous time takes its first occurrence", () => {
    expect(iso(zonedToUtc(2026, 3, 8, 2, 30, "America/New_York"))).toBe("2026-03-08T07:30:00.000Z");
    expect(iso(zonedToUtc(2026, 11, 1, 1, 30, "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("rotation", () => {
  it("weekly handoff stays 09:00 local across DST (the shift is 167 hours long)", () => {
    expect(iso(shiftStart(NY, 0))).toBe("2026-03-02T14:00:00.000Z");
    expect(iso(shiftStart(NY, 1))).toBe("2026-03-09T13:00:00.000Z");
    expect((shiftStart(NY, 1).getTime() - shiftStart(NY, 0).getTime()) / 3_600_000).toBe(167);
  });
  it("hands off exactly at the boundary and cycles through participants in order", () => {
    expect(resolveOnCall(NY, [], new Date("2026-03-09T12:59:59Z"))?.userId).toBe("a");
    expect(resolveOnCall(NY, [], new Date("2026-03-09T13:00:00Z"))?.userId).toBe("b");
    expect(resolveOnCall(NY, [], new Date("2026-03-16T13:00:00Z"))?.userId).toBe("c");
    expect(resolveOnCall(NY, [], new Date("2026-03-23T13:00:00Z"))?.userId).toBe("a");
  });
  it("a weekly rotation starts on the first handoff weekday on or after the start date", () => {
    const s = { ...NY, anchorDate: "2026-03-04" }; // a Wednesday
    expect(iso(shiftStart(s, 0))).toBe("2026-03-09T13:00:00.000Z");
    expect(resolveOnCall(s, [], new Date("2026-03-08T00:00:00Z"))).toBeNull();
  });
  it("daily rotation across the autumn fall-back day", () => {
    const s: OnCallSchedule = { ...NY, rotation: "daily", handoffTime: "08:00", anchorDate: "2026-10-30", participants: ["a", "b"] };
    expect(iso(shiftStart(s, 1))).toBe("2026-10-31T12:00:00.000Z"); // EDT
    expect(iso(shiftStart(s, 2))).toBe("2026-11-01T13:00:00.000Z"); // EST: the shift is 25 hours long
    expect(resolveOnCall(s, [], new Date("2026-11-01T12:59:00Z"))?.userId).toBe("b");
    expect(resolveOnCall(s, [], new Date("2026-11-01T13:00:00Z"))?.userId).toBe("a");
  });
  it("nobody is on call without participants or before the start", () => {
    expect(resolveOnCall({ ...NY, participants: [] }, [], new Date("2026-04-01T00:00:00Z"))).toBeNull();
    expect(resolveOnCall(NY, [], new Date("2026-03-01T00:00:00Z"))).toBeNull();
  });
  it("rotationShifts clips to the requested window", () => {
    const shifts = rotationShifts(NY, new Date("2026-03-05T00:00:00Z"), new Date("2026-03-12T00:00:00Z"));
    expect(shifts.map((s) => [iso(s.start), iso(s.end), s.userId])).toEqual([
      ["2026-03-05T00:00:00.000Z", "2026-03-09T13:00:00.000Z", "a"], ["2026-03-09T13:00:00.000Z", "2026-03-12T00:00:00.000Z", "b"]]);
  });
  it("one participant is on call continuously", () => {
    expect(resolveOnCall({ ...NY, participants: ["solo"] }, [], new Date("2026-06-01T00:00:00Z"))?.userId).toBe("solo");
  });
});

describe("overrides", () => {
  const swap = ov("o1", "z", "2026-03-10T00:00:00Z", "2026-03-11T00:00:00Z");
  it("replaces the rotation person only inside the window", () => {
    expect(resolveOnCall(NY, [swap], new Date("2026-03-09T23:59:00Z"))?.userId).toBe("b");
    const during = resolveOnCall(NY, [swap], new Date("2026-03-10T06:00:00Z"));
    expect(during).toMatchObject({ userId: "z", source: "override", overrideId: "o1" });
    expect(iso(during!.until)).toBe("2026-03-11T00:00:00.000Z");
    expect(resolveOnCall(NY, [swap], new Date("2026-03-11T00:00:00Z"))?.userId).toBe("b");
  });
  it("the most recently created of two overlapping overrides wins", () => {
    const later = ov("o2", "y", "2026-03-10T06:00:00Z", "2026-03-10T12:00:00Z", "2026-02-01T00:00:00Z");
    expect(resolveOnCall(NY, [swap, later], new Date("2026-03-10T07:00:00Z"))?.userId).toBe("y");
    expect(resolveOnCall(NY, [swap, later], new Date("2026-03-10T13:00:00Z"))?.userId).toBe("z");
  });
  it("covering a person's own shift (vacation) merges into the stretch", () => {
    const cover = ov("o3", "a", "2026-03-10T00:00:00Z", "2026-03-12T00:00:00Z"); // a covers b's shift: a's stretch then continues? no, c follows
    const t = onCallTimeline(NY, [cover], new Date("2026-03-09T13:00:00Z"), new Date("2026-03-13T00:00:00Z"));
    expect(t.map((s) => [s.userId, s.source])).toEqual([["b", "rotation"], ["a", "override"], ["b", "rotation"]]);
  });
  it("timeline segments are contiguous and cover the window", () => {
    const from = new Date("2026-03-01T00:00:00Z"); const to = new Date("2026-04-01T00:00:00Z");
    const t = onCallTimeline(NY, [swap], from, to);
    for (let i = 1; i < t.length; i++) expect(t[i].start.getTime()).toBe(t[i - 1].end.getTime());
    expect(iso(t[0].start)).toBe("2026-03-02T14:00:00.000Z"); // nothing before the rotation starts
    expect(iso(t[t.length - 1].end)).toBe(iso(to));
  });
});

describe("who is next", () => {
  it("is the next different person after the current stretch", () => {
    const next = resolveNextOnCall(NY, [], new Date("2026-03-10T00:00:00Z"));
    expect(next).toMatchObject({ userId: "c", source: "rotation" });
    expect(iso(next!.start)).toBe("2026-03-16T13:00:00.000Z");
  });
  it("sees an upcoming override, and the first shift when the rotation has not begun", () => {
    const swap = ov("o1", "z", "2026-03-12T00:00:00Z", "2026-03-13T00:00:00Z");
    expect(resolveNextOnCall(NY, [swap], new Date("2026-03-10T00:00:00Z"))).toMatchObject({ userId: "z", source: "override" });
    expect(resolveNextOnCall(NY, [], new Date("2026-03-01T00:00:00Z"))?.userId).toBe("a");
  });
  it("is null for a single-person rotation", () => {
    expect(resolveNextOnCall({ ...NY, participants: ["solo"] }, [], new Date("2026-06-01T00:00:00Z"))).toBeNull();
  });
});

describe("validation", () => {
  const uid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const good = { name: " Prod ", timezone: "Asia/Kolkata", rotation: "weekly", handoffTime: "09:30", handoffWeekday: 1, anchorDate: "2026-03-02", participants: [uid(1), uid(2)] };
  it("accepts a valid schedule and trims the name", () => {
    const r = validateScheduleInput(good);
    expect(r.ok && r.value.name).toBe("Prod");
  });
  it.each([
    [{ ...good, name: "" }], [{ ...good, timezone: "Mars/Base" }], [{ ...good, rotation: "monthly" }], [{ ...good, handoffTime: "9:30" }],
    [{ ...good, handoffWeekday: 7 }], [{ ...good, anchorDate: "2026-02-30" }], [{ ...good, participants: [] }], [{ ...good, participants: [uid(1), uid(1)] }], [{ ...good, participants: ["x"] }],
  ])("rejects %#", (body) => { expect(validateScheduleInput(body).ok).toBe(false); });
  it("validates overrides", () => {
    const now = new Date("2026-03-01T00:00:00Z");
    expect(validateOverrideInput({ userId: uid(1), startsAt: "2026-03-02T00:00:00Z", endsAt: "2026-03-03T00:00:00Z" }, now).ok).toBe(true);
    expect(validateOverrideInput({ userId: uid(1), startsAt: "2026-03-03T00:00:00Z", endsAt: "2026-03-02T00:00:00Z" }, now).ok).toBe(false);
    expect(validateOverrideInput({ userId: uid(1), startsAt: "2026-02-01T00:00:00Z", endsAt: "2026-02-02T00:00:00Z" }, now).ok).toBe(false);
    expect(validateOverrideInput({ userId: "nope", startsAt: "2026-03-02T00:00:00Z", endsAt: "2026-03-03T00:00:00Z" }, now).ok).toBe(false);
    expect(validateOverrideInput({ userId: uid(1), startsAt: "2026-03-02T00:00:00Z", endsAt: "2027-03-03T00:00:00Z" }, now).ok).toBe(false);
  });
  it("escalation steps accept a channel or an on-call schedule, never both or neither", () => {
    const id = uid(5);
    const r = validateSteps([{ delayMinutes: 0, scheduleId: id }, { delayMinutes: 5, channelId: id }]);
    expect(r.ok && r.steps).toEqual([{ delayMinutes: 0, channelId: null, scheduleId: id }, { delayMinutes: 5, channelId: id, scheduleId: null }]);
    expect(validateSteps([{ delayMinutes: 0, channelId: id, scheduleId: id }]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 0 }]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 0, scheduleId: "nope" }]).ok).toBe(false);
  });
});

describe("iCal", () => {
  it("escapes text and folds long lines at 75 octets without splitting characters", () => {
    expect(icalEscape("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
    const folded = foldLine("SUMMARY:" + "é".repeat(100));
    for (const line of folded.split("\r\n")) expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n").map((l, i) => (i ? l.slice(1) : l)).join("")).toBe("SUMMARY:" + "é".repeat(100));
  });
  it("emits one VEVENT per stretch in UTC with CRLF line endings", () => {
    const text = buildIcal({ id: "s1", name: "Prod" }, [{ start: new Date("2026-03-02T14:00:00Z"), end: new Date("2026-03-09T13:00:00Z"), userId: "a", source: "override", userName: "a@x.com" }], new Date("2026-03-01T00:00:00Z"));
    expect(text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(text).toContain("DTSTART:20260302T140000Z\r\n");
    expect(text).toContain("DTEND:20260309T130000Z\r\n");
    expect(text).toContain("SUMMARY:On call: a@x.com (override)\r\n");
    expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});
