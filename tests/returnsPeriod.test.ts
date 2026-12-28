import { describe, expect, it } from "vitest";
import { accountReturns, autoUnit, buckets, indexProfits, period } from "@/lib/manual/returns";

const iso = (date: string) => new Date(Date.parse(`${date}T12:00:00+09:00`)).toISOString();
const f = (date: string, amount: number) => ({ id: date + amount, date, amount, at: iso(date) });

describe("기간 수익률·수익금", () => {
  const pts = [
    { date: "2026-01-30", total: 1000 }, { date: "2026-02-10", total: 1100 },
    { date: "2026-02-27", total: 2200 }, { date: "2026-03-15", total: 2420 }, { date: "2026-03-31", total: 2300 },
  ];
  const r = accountReturns(pts, [f("2026-02-20", 1000)]);

  it("기간 첫 기록을 0원으로, 입금은 수익금에서 뺌", () => {
    const p = period(r, "2026-02-10", "2026-03-15");
    expect(p.map((x) => x.date)).toEqual(["2026-02-10", "2026-02-27", "2026-03-15"]);
    expect(p.map((x) => Math.round(x.profit))).toEqual([0, 100, 320]);
    expect(p.at(-1)!.ret).toBeCloseTo((1200 / 1100) * (2420 / 2200) * 100 - 100);
  });

  it("from 이 기록 사이면 그 직전 기록이 출발점, to 뒤 기록은 뺌", () => {
    const p = period(r, "2026-02-15", "2026-03-20");
    expect(p[0].date).toBe("2026-02-10");
    expect(p.at(-1)!.date).toBe("2026-03-15");
  });

  it("달마다 나누면 합이 전체 수익금", () => {
    const p = period(r, "", "");
    const b = buckets(p, "M");
    expect(b.map((x) => x.key)).toEqual(["2026-02", "2026-03"]);
    expect(Math.round(b[0].profit)).toBe(200);
    expect(Math.round(b[1].profit)).toBe(100);
    expect(b.reduce((s, x) => s + x.profit, 0)).toBeCloseTo(p.at(-1)!.profit);
    const g = b.reduce((s, x) => s * (1 + x.ret / 100), 1);
    expect((g - 1) * 100).toBeCloseTo(p.at(-1)!.ret);
  });

  it("주 단위는 월요일 날짜", () => {
    const p = period(r, "", "");
    expect(buckets(p, "W")[0].key).toBe("2026-02-09");
  });

  it("단위 고르기", () => {
    expect(autoUnit("2026-01-01", "2026-01-31")).toBe("D");
    expect(autoUnit("2026-01-01", "2026-04-01")).toBe("W");
    expect(autoUnit("2025-01-01", "2026-12-01")).toBe("M");
    expect(autoUnit("2020-01-01", "2026-12-01")).toBe("Y");
  });

  it("지수에 같은 입출금을 넣었다면 손익", () => {
    const bars = [{ date: "2026-01-30", close: 100 }, { date: "2026-02-27", close: 110 }, { date: "2026-03-31", close: 121 }];
    const p = period(r, "", "");
    const ip = indexProfits(p, bars);
    expect(ip[0]).toBe(0);
    expect(ip[2]).toBeCloseTo(100 + 0);
    expect(ip.at(-1)).toBeCloseTo(10 * 121 + (1000 / 110) * 121 - 2000);
  });
});
