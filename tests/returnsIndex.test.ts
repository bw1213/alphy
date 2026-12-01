import { describe, expect, it } from "vitest";
import { chain, indexMoney, indexReturns } from "@/lib/manual/returns";

const bars = [{ date: "2026-11-13", close: 100 }, { date: "2026-11-16", close: 110 }, { date: "2026-11-17", close: 121 }];

describe("지수 비교", () => {
  it("계좌 첫 기록일 종가를 0%로, 휴장일은 직전 종가", () => {
    expect(indexReturns([{ date: "2026-11-15" }, { date: "2026-11-16" }, { date: "2026-11-18" }], bars).map((v) => +v!.toFixed(4))).toEqual([0, 10, 21]);
    expect(indexReturns([{ date: "2026-11-01" }, { date: "2026-11-16" }], bars)).toEqual([null, null]);
  });

  it("같은 입출금을 지수에 넣었다면", () => {
    const list = chain([{ date: "2026-11-13", total: 1000, flow: 0 }, { date: "2026-11-16", total: 2100, flow: 1100 }, { date: "2026-11-17", total: 2000, flow: 0 }]);
    const m = indexMoney(list, bars)!;
    expect(m.value).toBeCloseTo((10 + 10) * 121);
    expect(m.profit).toBeCloseTo(2420 - 2100);
  });
});
