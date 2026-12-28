import { describe, expect, it } from "vitest";
import { runBacktest } from "@/lib/engine/engine";
import { businessDays } from "@/lib/data/synthetic";
import { STRATEGIES } from "@/lib/strategies";
import type { Bar } from "@/lib/engine/types";

const dates = businessDays("2020-01-01", "2021-12-31");
/** 하루 drift 만큼 오르고 ±wig 로 번갈아 출렁이는 시세 */
const walk = (drift: number, wig: number): Bar[] => {
  let px = 100;
  return dates.map((date, i) => {
    if (i) px *= 1 + drift + (i % 2 ? wig : -wig);
    return { date, open: px, high: px, low: px, close: px, volume: 1e6 };
  });
};
const def = (id: string) => STRATEGIES.find((s) => s.id === id)!;
const defaults = (id: string) => Object.fromEntries(def(id).params.map((x) => [x.key, x.default]));
const run = (id: string, data: Record<string, Bar[]>, p = defaults(id)) => runBacktest({
  data, strategy: (ctx) => def(id).targetWeights(ctx, p),
  settings: { rebalance: def(id).rebalance, stopLoss: null, takeProfit: null, rebalanceBand: 0.02, warmup: def(id).warmup(p) },
  costs: { commission: 0, slippage: 0, sellTax: 0 }, initialCash: 1e8,
});
const firstBuys = (res: ReturnType<typeof run>) => {
  const d = res.trades[0].date;
  const out: Record<string, number> = {};
  for (const t of res.trades.filter((x) => x.date === d)) out[t.ticker] = (out[t.ticker] ?? 0) + t.qty * t.price / 1e8;
  return out;
};

describe("모멘텀 상위 N 회전", () => {
  it("모멘텀 상위 3종목을 똑같이, 떨어지는 종목은 안 삼", () => {
    const res = run("rotation", { A: walk(0.003, 0.005), B: walk(0.002, 0.005), C: walk(0.001, 0.005), D: walk(-0.001, 0.005) });
    const w = firstBuys(res);
    expect(Object.keys(w).sort()).toEqual(["A", "B", "C"]);
    for (const t of ["A", "B", "C"]) expect(w[t]).toBeCloseTo(1 / 3, 1);
    expect(res.trades.some((t) => t.ticker === "D")).toBe(false);
  });
  it("다 떨어지면 현금", () => {
    const res = run("rotation", { A: walk(-0.001, 0.005), B: walk(-0.002, 0.005) });
    expect(res.trades).toHaveLength(0);
  });
});

describe("추세 + 위험 균형", () => {
  it("덜 출렁이는 종목에 더 많이, 내리막 종목은 현금, 합계 100% 이하", () => {
    const res = run("trend_parity", { CALM: walk(0.0005, 0.003), WILD: walk(0.001, 0.012), DOWN: walk(-0.001, 0.003) });
    const w = firstBuys(res);
    expect(w.DOWN).toBeUndefined();
    expect(w.CALM).toBeGreaterThan(w.WILD * 3);
    const sum = w.CALM + w.WILD;
    expect(sum).toBeLessThanOrEqual(1.001);
  });
  it("목표 변동성을 낮추면 덜 담음", () => {
    const data = { CALM: walk(0.0005, 0.003), WILD: walk(0.001, 0.012) };
    const sum = (res: ReturnType<typeof run>) => Object.values(firstBuys(res)).reduce((a, b) => a + b, 0);
    expect(sum(run("trend_parity", data, { ...defaults("trend_parity"), target: 3 }))).toBeLessThan(sum(run("trend_parity", data)));
  });
});

describe("모멘텀 회전 (조절 많은 버전)", () => {
  const data = () => ({ A: walk(0.003, 0.005), B: walk(0.002, 0.005), C: walk(0.001, 0.005), D: walk(-0.001, 0.005) });
  it("기본값은 모멘텀 상위 N 회전과 같은 매매", () => {
    const a = run("rotation", data()), b = run("rotation_plus", data());
    expect(b.trades.map((t) => [t.date, t.ticker, t.qty])).toEqual(a.trades.map((t) => [t.date, t.ticker, t.qty]));
  });
  it("피난처: 남는 몫을 가장 덜 출렁이는 오르는 종목에", () => {
    const d = { UP: walk(0.003, 0.01), SAFE: walk(0.0002, 0.001), DOWN: walk(-0.002, 0.01) };
    const w = firstBuys(run("rotation_plus", d, { ...defaults("rotation_plus"), topK: 3, minMom: 5, safe: 1 }));
    expect(w.UP).toBeCloseTo(1 / 3, 1);
    expect(w.SAFE).toBeCloseTo(2 / 3, 1);
    expect(w.DOWN).toBeUndefined();
  });
  it("변동성 목표를 낮추면 덜 담음", () => {
    const sum = (res: ReturnType<typeof run>) => Object.values(firstBuys(res)).reduce((a, b) => a + b, 0);
    const d = { A: walk(0.003, 0.02), B: walk(0.002, 0.02), C: walk(0.001, 0.02) };
    expect(sum(run("rotation_plus", d, { ...defaults("rotation_plus"), volT: 10 }))).toBeLessThan(sum(run("rotation_plus", d)) - 0.2);
  });
  it("변동성 목표 기간을 늘리면 그 전의 큰 출렁임도 반영", () => {
    const sum = (res: ReturnType<typeof run>) => Object.values(firstBuys(res)).reduce((a, b) => a + b, 0);
    let px = 100;
    const calmLate = dates.map((date, i) => { if (i) px *= 1.002 + (i % 2 ? 1 : -1) * (i < 190 ? 0.03 : 0.003); return { date, open: px, high: px, low: px, close: px, volume: 1e6 }; });
    const d = { A: calmLate };
    const p = { ...defaults("rotation_plus"), topK: 1, volT: 20 };
    expect(sum(run("rotation_plus", d, { ...p, volDays: 120 }))).toBeLessThan(sum(run("rotation_plus", d, p)) - 0.2);
  });
  it("남는 현금을 금리 ETF에: 금리 ETF는 후보에서 빠지고 남는 몫을 모두 받음", () => {
    const d = { UP: walk(0.003, 0.01), CASH: walk(0.0001, 0), DOWN: walk(-0.002, 0.01) };
    const p = { ...defaults("rotation_plus"), topK: 2 };
    expect(firstBuys(run("rotation_plus", d, p)).CASH).toBeCloseTo(0.5, 1);
    const w = firstBuys(run("rotation_plus", d, { ...p, park: 1 }));
    expect(w.UP).toBeCloseTo(0.5, 1);
    expect(w.CASH).toBeCloseTo(0.5, 1);
    const all = firstBuys(run("rotation_plus", { CASH: walk(0.0001, 0), DOWN: walk(-0.002, 0.01) }, { ...p, park: 1 }));
    expect(all.CASH).toBeCloseTo(1, 1);
  });
  it("park 2: 환율로 3%를 넘게 출렁이는 달러 단기채도 가장 덜 출렁이면 남는 현금을 받음", () => {
    const fxCash = walk(0.0002, 0.004);
    const p = { ...defaults("rotation_plus"), topK: 2 };
    const two = { CASH: fxCash, DOWN: walk(-0.002, 0.01) };
    expect(firstBuys(run("rotation_plus", two, { ...p, park: 1 })).CASH).toBeCloseTo(0.5, 1);
    expect(firstBuys(run("rotation_plus", two, { ...p, park: 2 })).CASH).toBeCloseTo(1, 1);
    const wild = { UP: walk(0.003, 0.02), DOWN: walk(-0.002, 0.02) };
    expect(firstBuys(run("rotation_plus", wild, { ...p, park: 2 }))).toEqual(firstBuys(run("rotation_plus", wild, p)));
  });
  it("금리 ETF가 분배락으로 뚝 떨어져도 남는 현금을 받음", () => {
    const p = { ...defaults("rotation_plus"), park: 1 };
    const signal = 252, ex = signal - 10;
    const CASH = walk(0.0001, 0).map((b, i) => { const c = b.close * (i >= ex ? 0.97 : 1); return { ...b, open: c, high: c, low: c, close: c }; });
    const res = runBacktest({
      data: { CASH, DOWN: walk(-0.002, 0.01) }, strategy: (ctx) => def("rotation_plus").targetWeights(ctx, p),
      dividends: { CASH: [{ date: dates[ex], amount: walk(0.0001, 0)[ex].close * 0.03 }] }, dividendTax: 0,
      settings: { rebalance: "D", stopLoss: null, takeProfit: null, rebalanceBand: 0.02, warmup: signal + 1 },
      costs: { commission: 0, slippage: 0, sellTax: 0 }, initialCash: 1e8,
    });
    expect(firstBuys(res).CASH).toBeCloseTo(1, 1);
    expect(res.trades[0].date).toBe(dates[signal + 1]);
  });
  it("여러 설정 평균: 종목 수 N·N-1 로 고른 비중의 평균", () => {
    const w = firstBuys(run("rotation_plus", data(), { ...defaults("rotation_plus"), topK: 2, ens: 1 }));
    expect(w.A).toBeCloseTo(0.75, 1);
    expect(w.B).toBeCloseTo(0.25, 1);
    expect(w.C).toBeUndefined();
  });
});

describe("위험자산 한도 (IRP)", () => {
  const p = () => ({ ...defaults("rotation_plus"), topK: 2, safe1: 423160, safe2: 476760 });
  it("안전자산 말고는 한도까지만, 줄인 몫은 오르는 안전자산으로", () => {
    const d = { "069500": walk(0.003, 0.01), "133690": walk(0.0025, 0.01), "476760": walk(0.001, 0.005), "423160": walk(0.0001, 0) };
    const off = firstBuys(run("rotation_plus", d, p()));
    expect(off["069500"] + off["133690"]).toBeCloseTo(1, 1);
    const w = firstBuys(run("rotation_plus", d, { ...p(), riskCap: 70 }));
    expect(w["069500"] + w["133690"]).toBeCloseTo(0.7, 1);
    expect(w["476760"]).toBeCloseTo(0.3, 1);
    expect(w["423160"]).toBeUndefined();
  });
  it("이미 고른 안전자산이 있으면 그 종목이 줄인 몫을 받고, 한도 안이면 그대로", () => {
    const d = { "069500": walk(0.003, 0.01), "476760": walk(0.0025, 0.005), "423160": walk(0.0001, 0), DOWN: walk(-0.002, 0.01) };
    const w = firstBuys(run("rotation_plus", d, { ...p(), riskCap: 40 }));
    expect(w["069500"]).toBeCloseTo(0.4, 1);
    expect(w["476760"]).toBeCloseTo(0.6, 1);
    const same = firstBuys(run("rotation_plus", d, { ...p(), riskCap: 70 }));
    expect(same["069500"]).toBeCloseTo(0.5, 1);
  });
});

describe("모멘텀 회전(조절) 고르는 법 바꾸기", () => {
  const d = () => ({ SMOOTH: walk(0.002, 0), JUMPY: walk(0.003, 0.03) });
  const p1 = () => ({ ...defaults("rotation_plus"), topK: 1 });
  it("기본은 모멘텀이 큰 출렁이는 종목", () => {
    expect(Object.keys(firstBuys(run("rotation_plus", d(), p1())))).toEqual(["JUMPY"]);
  });
  it("효율 비율·꾸준히 오른 날 우대는 곧게 오르는 종목", () => {
    expect(Object.keys(firstBuys(run("rotation_plus", d(), { ...p1(), er: 63 })))).toEqual(["SMOOTH"]);
    expect(Object.keys(firstBuys(run("rotation_plus", d(), { ...p1(), topK: 1, fip: 1 })))).toEqual(["SMOOTH"]);
  });
  it("중간선거 해(2022)에만 비중을 줄임", () => {
    let px = 100;
    const A = businessDays("2020-01-01", "2022-12-31").map((date, i) => { if (i) px *= 1.002; return { date, open: px, high: px, low: px, close: px, volume: 1e6 }; });
    const res = run("rotation_plus", { A }, { ...p1(), mid: 50 });
    const at = (d: string) => res.equity.filter((e) => e.date <= d).at(-1)!;
    expect(at("2021-12-30").cash / at("2021-12-30").equity).toBeLessThan(0.01);
    expect(at("2022-06-30").cash / at("2022-06-30").equity).toBeGreaterThan(0.45);
  });
  it("200일선보다 너무 오른 종목은 뺌", () => {
    const x = { FAST: walk(0.004, 0), SLOW: walk(0.001, 0) };
    expect(Object.keys(firstBuys(run("rotation_plus", x, p1())))).toEqual(["FAST"]);
    expect(Object.keys(firstBuys(run("rotation_plus", x, { ...p1(), hot: 30 })))).toEqual(["SLOW"]);
  });
});

describe("현금·금리 ETF만 있을 때 매일 계산 (ctx.state.flatDaily)", () => {
  const strat = (flat: number, calls: string[]) => (ctx: any) => {
    ctx.state.flatDaily = flat;
    calls.push(ctx.date);
    return (ctx.date >= "2020-05-12" ? { A: 1 } : {}) as Record<string, number>;
  };
  const go = (flat: number, calls: string[]) => runBacktest({
    data: { A: walk(0.001, 0.01) }, strategy: strat(flat, calls),
    settings: { rebalance: "M", stopLoss: null, takeProfit: null, rebalanceBand: 0.02, warmup: 61 },
    costs: { commission: 0, slippage: 0, sellTax: 0 }, initialCash: 1e8,
  });
  it("꺼져 있으면 월말까지 기다림", () => {
    expect(go(0, []).trades[0].date).toBe("2020-06-01");
  });
  it("켜면 현금인 동안 매일 계산해 다음 날 바로 사고, 산 뒤엔 다시 월말에만", () => {
    const calls: string[] = [];
    const res = go(1, calls);
    expect(res.trades[0].date).toBe("2020-05-13");
    const after = calls.filter((d) => d > "2020-05-13" && d < "2020-07-01");
    expect(after).toEqual(["2020-05-29", "2020-06-30"]);
  });
  it("5 영업일 간격이면 현금인 동안 매주 한 번만 계산", () => {
    const calls: string[] = [];
    const res = go(5, calls);
    const daily: string[] = [];
    go(1, daily);
    const n = (c: string[]) => c.filter((d) => d >= "2020-04-01" && d <= "2020-05-12").length;
    expect(n(daily)).toBeGreaterThan(25);
    expect(n(calls)).toBeLessThanOrEqual(9);
    expect(res.trades[0].date >= "2020-05-13" && res.trades[0].date <= "2020-05-20").toBe(true);
  });
});

describe("모멘텀 회전(조절) 분배금 판단 (tr 2)", () => {
  const kofr = walk(-0.0001, 0);
  const divs = dates.filter((d, i) => i && d.slice(5, 7) !== dates[i - 1].slice(5, 7)).map((date) => ({ date, amount: 0.25 }));
  const go = (tr: number) => runBacktest({
    data: { K: kofr }, dividends: { K: divs }, strategy: (ctx: any) => def("rotation_plus").targetWeights(ctx, { ...defaults("rotation_plus"), tr }),
    settings: { rebalance: "M", stopLoss: null, takeProfit: null, rebalanceBand: 0.02, warmup: 252 },
    costs: { commission: 0, slippage: 0, sellTax: 0 }, initialCash: 1e8,
  } as any);

  it("가격만 보면 금리 ETF 모멘텀이 음수라 현금, 분배금 넣고 판단하면 보유", () => {
    expect(go(0).trades).toHaveLength(0);
    const res = go(2);
    expect(res.trades.length).toBeGreaterThan(0);
    const sc = res.signal!.scores!.K;
    expect(sc["모멘텀 1·3·6·12개월"]).toBeGreaterThan(0);
    expect(sc["순위 점수 1·3·6·12개월"]).toBeLessThan(0);
  });
});

describe("전략 계산 수치 (ctx.scores)", () => {
  it("모멘텀 회전(조절)은 마지막 날 종목별 모멘텀·기준까지·3개월·변동성을 남김", () => {
    const res = run("rotation_plus", { UP: walk(0.002, 0.01), DOWN: walk(-0.002, 0.01) });
    const sc = res.signal!.scores!;
    expect(Object.keys(sc.UP)).toEqual(["모멘텀 1·3·6·12개월", "0% 넘으려면", "3개월", "변동성"]);
    expect(sc.UP["모멘텀 1·3·6·12개월"]).toBeGreaterThan(0);
    expect(sc.UP["0% 넘으려면"]).toBeNaN();
    expect(sc.DOWN["모멘텀 1·3·6·12개월"]).toBeLessThan(0);
    const need = sc.DOWN["0% 넘으려면"];
    expect((1 + need / 100) * (1 + sc.DOWN["모멘텀 1·3·6·12개월"] / 100)).toBeCloseTo(1, 6);
    const ens = run("rotation_plus", { UP: walk(0.002, 0.01) }, { ...defaults("rotation_plus"), ens: 1 }).signal!.scores!;
    expect(Object.keys(ens.UP).slice(0, 2)).toEqual(["모멘텀 1·3·6·12개월", "모멘텀 3·6·12개월"]);
  });

  it("예전 버전 기본 전략 코드로 저장한 전략도 지금 기본 전략으로 알아봄", async () => {
    const { builtinOfCode } = await import("@/lib/strategies");
    const { readFileSync } = await import("fs");
    const old = readFileSync(new URL("./fixtures/rotation-plus-2026-12-08.txt", import.meta.url), "utf8");
    expect(old).not.toBe(def("rotation_plus").code);
    expect(builtinOfCode(old)?.id).toBe("rotation_plus");
    expect(builtinOfCode(def("rotation").code)?.id).toBe("rotation");
    expect(builtinOfCode(old + "\nctx.notes = {};")).toBeUndefined();
  });
});

describe("모멘텀 회전(조절) 닮은 달·모멘텀 평균", () => {
  const long = businessDays("2010-01-01", "2023-12-29");
  const months = (sign: (m: number) => number): Bar[] => {
    let px = 100;
    return long.map((date, i) => {
      if (i) px *= 1 + sign(Math.floor(i / 21)) + (i % 2 ? 0.002 : -0.002);
      return { date, open: px, high: px, low: px, close: px, volume: 1e6 };
    });
  };
  const at = (data: Record<string, Bar[]>, p: Record<string, number>) => {
    const all = { ...defaults("rotation_plus"), ...p };
    return runBacktest({ data, strategy: (ctx) => def("rotation_plus").targetWeights(ctx, all),
      settings: { rebalance: 21, stopLoss: null, takeProfit: null, rebalanceBand: 0.02, warmup: def("rotation_plus").warmup(all) },
      costs: { commission: 0, slippage: 0, sellTax: 0 }, initialCash: 1e8 });
  };
  // A 는 6개월마다 한 달 크게 빠지고, B 는 천천히 꾸준히 오름
  const data = () => ({ A: months((m) => (m % 6 === 5 ? -0.006 : 0.003)), B: months(() => 0.0005) });

  it("닮은 달 다음에 늘 빠졌던 종목을 피해 되풀이되는 하락을 비켜 감", () => {
    const off = at(data(), { topK: 1 }), on = at(data(), { topK: 1, like: 5, likeW: 0, likeCut: 1 });
    const from = on.trades[0].date;
    const growth = (r: ReturnType<typeof at>) => r.equity.at(-1)!.equity / r.equity.find((x) => x.date >= from)!.equity;
    expect(on.trades.some((t) => t.ticker === "B" && t.side === "BUY")).toBe(true);
    expect(growth(on)).toBeGreaterThan(growth(off));
  });
  it("미래 시세가 달라도 그날까지의 매매는 같음", () => {
    const d = data(), cut = long[3300];
    const changed = Object.fromEntries(Object.entries(d).map(([t, b]) => [t, b.map((x) => (x.date > cut ? { ...x, open: 50, high: 50, low: 50, close: 50 } : x))]));
    const p = { topK: 1, like: 5, likeW: 2, likeCut: 1, smooth: 4 };
    const until = (x: Record<string, Bar[]>) => at(x, p).trades.filter((t) => t.date <= cut);
    expect(until(changed)).toEqual(until(d));
    expect(until(d).length).toBeGreaterThan(0);
  });
  it("모멘텀 평균은 하루만 튄 종목에 덜 흔들림", () => {
    const spike = walk(0.0005, 0.005).map((b, i, a) => (i === a.length - 1 ? { ...b, close: b.close * 1.3 } : b));
    const pick = (smooth: number) => run("rotation_plus", { S: spike, T: walk(0.0015, 0.005) }, { ...defaults("rotation_plus"), topK: 1, smooth }).signal!.scores!;
    const gap = (smooth: number) => { const s = pick(smooth); const k = Object.keys(s.S)[0]; return s.S[k] - s.T[k]; };
    expect(gap(4)).toBeLessThan(gap(0));
  });
});
