import { describe, expect, it } from "vitest";
import { totalReturnClose } from "@/lib/engine/context";
import { runBacktest } from "@/lib/engine/engine";

describe("분배금 넣은 종가", () => {
  it("배당락일에 빠진 금액을 다시 넣음", () => {
    const close = Float64Array.from([NaN, 100, 98, 99]);
    const tr = totalReturnClose(close, Float64Array.from([NaN, 100, 98, 99]), new Map([[2, 2]]));
    expect(Number.isNaN(tr[0])).toBe(true);
    expect(tr[1]).toBe(100);
    expect(tr[2]).toBeCloseTo(100);
    expect(tr[3]).toBeCloseTo(100 * 99 / 98);
  });

  it("ctx.tr 를 켜면 수익률이 분배금을 포함", () => {
    const dates = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"];
    const bars = (c: number[]) => c.map((x, k) => ({ date: dates[k], open: x, high: x, low: x, close: x, volume: 1000 }));
    const seen: number[][] = [];
    runBacktest({
      data: { A: bars([100, 98, 98, 98]) }, benchmark: null, dividends: { A: [{ date: "2024-01-03", amount: 2 }] },
      settings: { rebalance: "D", stopLoss: null, takeProfit: null, warmup: 0 },
      strategy: (ctx: any) => { const raw = ctx.ret("A", 1); ctx.tr = true; seen.push([raw, ctx.ret("A", 1)]); return {}; },
    } as any);
    const day = seen.find((x) => Math.abs(x[0] + 0.02) < 1e-9);
    expect(day).toBeDefined();
    expect(day![1]).toBeCloseTo(0);
  });
});
