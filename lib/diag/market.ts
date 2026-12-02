/**
 * GET /api/diag/market : 시장 정보 출처(토스증권 → 한국투자증권)마다 실제로 불러 보기 (조회만).
 * 키는 내보내지 않고 출처 이름·성공 여부·걸린 시간·공개 시세 요약만 돌려준다.
 */
import type { MarketData } from "../market/provider";
import { marketSources } from "../market/sources";

export interface MarketCheck { step: string; ok: boolean; ms: number; info?: Record<string, unknown>; error?: string; skipped?: boolean }
export interface MarketSourceReport { id: string; label: string; checks: MarketCheck[] }

const kstDay = (t: number) => new Date(t + 9 * 3600_000).toISOString().slice(0, 10);

async function step(name: string, fn: (() => Promise<Record<string, unknown>>) | null): Promise<MarketCheck> {
  if (!fn) return { step: name, ok: false, ms: 0, skipped: true };
  const t0 = Date.now();
  try { return { step: name, ok: true, ms: Date.now() - t0, info: await fn() }; }
  catch (e) { return { step: name, ok: false, ms: Date.now() - t0, error: (e as Error).message }; }
}

const span = (bars: { date: string; close: number }[]) => ({ count: bars.length, first: bars[0]?.date ?? null, last: bars.at(-1)?.date ?? null, lastClose: bars.at(-1)?.close ?? null });

export async function checkSource(s: MarketData, opts: { since?: string; now?: number } = {}): Promise<MarketSourceReport> {
  const now = opts.now ?? Date.now();
  const today = kstDay(now), monthAgo = kstDay(now - 30 * 864e5), since = opts.since ?? "2000-01-01";
  const checks = [
    await step("현재가 005930", s.quote ? async () => ({ price: await s.quote!("005930") }) : null),
    await step("현재가 AAPL", s.quote ? async () => ({ price: await s.quote!("AAPL") }) : null),
    await step("오늘 거래량 005930", s.dayVolume ? async () => ({ volume: await s.dayVolume!("005930", today) }) : null),
    await step("일봉 005930 (최근 한 달)", s.daily ? async () => span(await s.daily!("005930", monthAgo, today)) : null),
    await step(`일봉 005930 (${since}~, 이력 길이)`, s.daily ? async () => span(await s.daily!("005930", since, today)) : null),
    await step(`KOSPI 지수 (${since}~)`, s.daily ? async () => span(await s.daily!("KOSPI", since, today)) : null),
    await step(`미국 일봉 AAPL (${since}~)`, s.usDaily ? async () => span(await s.usDaily!("AAPL", since, today)) : null),
    await step("원/달러 환율 (최근 한 달)", s.fxDaily ? async () => span(await s.fxDaily!(monthAgo, today)) : null),
    await step("한국 장 운영", s.calendar ? async () => {
      const d = await s.calendar!("KR", today);
      return { days: d.length, closed: d.filter((x) => !x.open).map((x) => x.date), special: d.filter((x) => x.openAt || x.closeAt) };
    } : null),
    await step("미국 장 운영", s.calendar ? async () => {
      const d = await s.calendar!("US", today);
      return { days: d.length, closed: d.filter((x) => !x.open).map((x) => x.date), special: d.filter((x) => x.openAt || x.closeAt) };
    } : null),
    await step("종목 목록 KOSPI", s.stocks ? async () => {
      const r = await s.stocks!("KOSPI");
      return { count: r.length, etf: r.filter((x) => x.type === "ETF").length, sample: r.filter((x) => ["005930", "069500"].includes(x.code)) };
    } : null),
    await step("종목 목록 NASDAQ", s.stocks ? async () => ({ count: (await s.stocks!("NASDAQ")).length }) : null),
  ];
  return { id: s.id, label: s.label, checks };
}

export async function marketReport(opts: { since?: string | null } = {}) {
  const sources = marketSources();
  const since = opts.since && /^\d{4}-\d{2}-\d{2}$/.test(opts.since) ? opts.since : undefined;
  const reports: MarketSourceReport[] = [];
  for (const s of sources) reports.push(await checkSource(s, { since }));
  return { order: sources.map((s) => s.label), sources: reports };
}
