"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import Login, { fetchAuth, type AuthState } from "@/components/Login";
import { fetchJob } from "@/lib/client/fetchData";
import type { AutoOrder } from "@/lib/auto/evening";
import type { ManualPosition, ManualTrade } from "@/lib/manual/store";
import type { KisView, PriceBook, Snapshot } from "@/lib/manual/value";
import type { Fill } from "@/lib/accounts/fills";
import { accountReturns, annualized, autoUnit, buckets, combinedReturns, indexMoney, indexProfits, indexReturns, maxDrawdown, period, type BucketUnit, type Flow, type PeriodPoint, type ReturnPoint } from "@/lib/manual/returns";
import type { IndexBars } from "@/lib/engine/metrics";
import Info from "@/components/Info";
import AppNav from "@/components/AppNav";
import { sortByOrder } from "@/lib/accounts/sortOrder";

interface Last { runDate: string; orders: AutoOrder[]; label: string }
interface DashState {
  today: string;
  order?: string[];
  prices: PriceBook | null;
  points: Record<string, Snapshot[]>;
  flows: Record<string, Flow[]>;
  retFlows?: Record<string, Flow[]>;
  kisMore?: { id: string; name: string; broker?: string; view: KisView | null; plan: { label: string; enabled: boolean; market: "KR" | "US" } | null; last: Last | null }[];
  manual: { id: string; name: string; broker: string; cash: number; positions: ManualPosition[]; plan: { label: string; enabled: boolean } | null; last: Last | null }[];
  trades: ManualTrade[];
  fills?: Fill[];
}

/** 화면에서 쓰는 계좌 하나 (자동·수동 모두 같은 모양) */
interface Acct {
  id: string; name: string; broker: string; kind: "auto" | "manual";
  total: number; cash: number; cost: number;
  holdings: { ticker: string; name: string; qty: number; avgPrice: number; price: number | null; value: number }[];
  plan: string | null; last: Last | null; slot: number;
}

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
/** 큰 금액을 짧게: 1.2억, 3,400만 */
const short = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "-" : "";
  if (a >= 1e8) return `${s}${(a / 1e8).toFixed(a >= 1e9 ? 0 : 1)}억`;
  if (a >= 1e4) return `${s}${Math.round(a / 1e4).toLocaleString("ko-KR")}만`;
  return `${s}${Math.round(a).toLocaleString("ko-KR")}`;
};
const signed = (n: number) => `${n >= 0 ? "+" : "-"}${won(Math.abs(n))}`;
const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;

const SLOTS = 8;
const PICK_KEY = "alphy.dashboard.accounts";
const PERIOD_KEY = "alphy.dashboard.period";

type Range = "1M" | "3M" | "YTD" | "1Y" | "ALL" | "CUSTOM";
const RANGE_LABEL: Record<Range, string> = { "1M": "1개월", "3M": "3개월", YTD: "올해", "1Y": "1년", ALL: "전체", CUSTOM: "직접" };
const UNIT_LABEL: Record<BucketUnit, string> = { D: "일별", W: "주별", M: "월별", Y: "연별" };
const bucketName = (k: string, u: BucketUnit) => (u === "D" ? k.slice(5) : u === "W" ? `${k.slice(5)} 주` : u === "M" ? `${k.slice(2, 4)}.${k.slice(5)}` : k);

function useColors() {
  const read = () => {
    const fallback = { s: ["#2a78d6", "#eb6834", "#1f9e89", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"], grid: "#ecebe7", t2: "#52514e", t3: "#8a8984", up: "#c62828", down: "#2a78d6", surface: "#fcfcfb" };
    if (typeof window === "undefined") return fallback;
    const cs = getComputedStyle(document.documentElement);
    const g = (k: string) => cs.getPropertyValue(k).trim();
    return { s: Array.from({ length: SLOTS }, (_, i) => g(`--series-${i + 1}`) || fallback.s[i]), grid: g("--grid"), t2: g("--text-2"), t3: g("--text-3"), up: g("--bad"), down: g("--accent"), surface: g("--surface") };
  };
  const [c, setC] = useState(read);
  useEffect(() => {
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const f = () => setC(read());
    f();
    m.addEventListener("change", f);
    const mo = new MutationObserver(f);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { m.removeEventListener("change", f); mo.disconnect(); };
  }, []);
  return c;
}

function Tip({ active, payload, label, fmt = won, total }: any) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p: any) => p.value != null);
  return (
    <div className="chart-tip">
      {label != null && <div className="d">{label}</div>}
      {rows.map((p: any) => (
        <div className="r" key={p.dataKey + p.name}>
          <span><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: p.color ?? p.payload?.fill, marginRight: 6 }} />{p.name}</span>
          <b>{fmt(p.value)}</b>
        </div>
      ))}
      {total && rows.length > 1 && <div className="r" style={{ borderTop: "1px solid var(--border)", marginTop: 4, paddingTop: 4 }}><span>합계</span><b>{fmt(rows.reduce((s: number, p: any) => s + p.value, 0))}</b></div>}
    </div>
  );
}

/** 막대 하나에 이름·값 툴팁 */
function BarTip({ active, payload, fmt = won }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="chart-tip">
      <div className="d">{d.name}</div>
      <div className="r"><span>{payload[0].name}</span><b>{fmt(payload[0].value)}</b></div>
      {d.note && <div className="r"><span>{d.note}</span></div>}
    </div>
  );
}

/** 계좌 고르기 버튼 모양 */
const chip = (on: boolean): React.CSSProperties => ({
  width: "auto", whiteSpace: "nowrap", padding: "4px 10px", fontSize: 12, borderRadius: 999, display: "inline-flex", alignItems: "center",
  ...(on ? { borderColor: "var(--accent)", color: "var(--accent)", fontWeight: 600 } : {}),
});

export default function DashboardPage() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [st, setSt] = useState<DashState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warn, setWarn] = useState<string[]>([]);
  const [range, setRangeRaw] = useState<Range>("3M");
  const [custom, setCustomRaw] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [mode, setMode] = useState<"ret" | "profit">("ret");
  const [unit, setUnit] = useState<BucketUnit | null>(null);
  useEffect(() => { try { const v = JSON.parse(localStorage.getItem(PERIOD_KEY) ?? "null"); if (v?.range in RANGE_LABEL) { setRangeRaw(v.range); if (v.custom) setCustomRaw(v.custom); } } catch { /* 없음 */ } }, []);
  const savePeriod = (r: Range, cu: { from: string; to: string }) => { setRangeRaw(r); setCustomRaw(cu); try { localStorage.setItem(PERIOD_KEY, JSON.stringify({ range: r, custom: cu })); } catch { /* 저장 못 함 */ } };
  const setRange = (r: Range) => savePeriod(r, custom);
  const [table, setTable] = useState(false);
  // 고른 계좌 (null = 전체). 이 브라우저에만 기억
  const [pick, setPick] = useState<string[] | null>(null);
  useEffect(() => { try { const v = JSON.parse(localStorage.getItem(PICK_KEY) ?? "null"); if (Array.isArray(v)) setPick(v); } catch { /* 없음 */ } }, []);
  const savePick = (v: string[] | null) => { setPick(v); try { if (v) localStorage.setItem(PICK_KEY, JSON.stringify(v)); else localStorage.removeItem(PICK_KEY); } catch { /* 저장 못 함 */ } };
  const c = useColors();

  const load = useCallback(async () => {
    const r = await fetch("/api/dashboard", { cache: "no-store" });
    if (r.ok) setSt(await r.json()); else setError("대시보드를 읽지 못했습니다.");
  }, []);
  useEffect(() => { fetchAuth().then((a) => { setAuth(a); if (a.loggedIn) load(); }).catch(() => setError("로그인 상태를 읽지 못했습니다")); }, [load]);

  const refresh = async () => {
    setBusy(true); setError(""); setWarn([]);
    try {
      const r: any = await fetchJob("/api/dashboard", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "refresh" }) }, undefined, undefined, 720, 2000, "새로 고침");
      setWarn(r?.warnings ?? []);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const all = useMemo<Acct[]>(() => {
    if (!st) return [];
    const out: Acct[] = [];
    const kisAccts = st.kisMore ?? [];
    for (const k of kisAccts) {
      const v = k.view;
      out.push({
        id: k.id, name: `${k.name}${v?.env === "mock" ? " (모의)" : ""}`, broker: k.broker ?? "한국투자증권", kind: "auto",
        total: v?.total ?? 0, cash: v?.cash ?? 0, cost: v ? v.positions.reduce((s, p) => s + p.qty * p.avgPrice, 0) : 0,
        holdings: (v?.positions ?? []).map((p) => ({ ticker: p.ticker, name: p.name, qty: p.qty, avgPrice: p.avgPrice, price: p.price || null, value: p.value })),
        plan: k.plan ? `${k.plan.label} (자동${k.plan.enabled ? "" : ", 꺼짐"})` : null, last: k.last, slot: 0,
      });
    }
    for (const a of st.manual) {
      const hs = a.positions.map((p) => {
        const px = st.prices?.map[p.ticker]?.close ?? null;
        return { ticker: p.ticker, name: p.name ?? st.prices?.map[p.ticker]?.name ?? p.ticker, qty: p.qty, avgPrice: p.avgPrice, price: px, value: p.qty * (px ?? p.avgPrice) };
      });
      out.push({
        id: a.id, name: a.name, broker: a.broker, kind: "manual", cash: a.cash, total: a.cash + hs.reduce((s, h) => s + h.value, 0),
        cost: hs.reduce((s, h) => s + h.qty * h.avgPrice, 0), holdings: hs,
        plan: a.plan ? `${a.plan.label}${a.plan.enabled ? "" : " (꺼짐)"}` : null, last: a.last, slot: 0,
      });
    }
    const sorted = sortByOrder(out, st.order ?? []);
    // 색은 계좌 순서로 고정 (8개 넘으면 9번째부터 "기타"로 묶음)
    sorted.forEach((a, i) => { a.slot = Math.min(i, SLOTS - 1); });
    return sorted;
  }, [st]);

  // 지운 계좌는 고른 목록에서 빼고, 남는 게 없으면 전체
  const picked = useMemo(() => {
    if (!pick) return null;
    const ids = pick.filter((id) => all.some((a) => a.id === id));
    return ids.length || !all.length ? ids : null;
  }, [pick, all]);
  const accts = useMemo(() => (picked ? all.filter((a) => picked.includes(a.id)) : all), [all, picked]);
  const toggle = (id: string) => {
    // 전체 보기에서 누르면 그 계좌만, 그다음부터는 더하고 빼기
    if (!picked) return savePick([id]);
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    savePick(next.length === all.length ? null : next);
  };

  const many = all.length > SLOTS;
  const seriesOf = (a: Acct) => (many && a.slot === SLOTS - 1 ? "other" : a.id);
  const seriesName = (k: string) => (k === "other" ? "기타 계좌" : accts.find((a) => a.id === k)?.name ?? k);
  const seriesKeys = [...new Set(accts.map(seriesOf))];
  const slotOf = (k: string) => (k === "other" ? SLOTS - 1 : accts.find((a) => a.id === k)?.slot ?? 0);

  const total = accts.reduce((s, a) => s + a.total, 0);
  const cash = accts.reduce((s, a) => s + a.cash, 0);
  const priced = accts.flatMap((a) => a.holdings.filter((h) => h.price != null));
  const pnl = priced.reduce((s, h) => s + h.value - h.qty * h.avgPrice, 0);
  const pnlBase = priced.reduce((s, h) => s + h.qty * h.avgPrice, 0);
  const todo = accts.flatMap((a) => (a.last?.orders ?? []).map((o) => ({ a, o, runDate: a.last!.runDate })));

  const { fromDate, toDate } = useMemo(() => {
    if (!st) return { fromDate: "", toDate: "" };
    if (range === "CUSTOM") return { fromDate: custom.from, toDate: custom.to && custom.to < st.today ? custom.to : "" };
    if (range === "ALL") return { fromDate: "", toDate: "" };
    if (range === "YTD") return { fromDate: `${Number(st.today.slice(0, 4)) - 1}-12-31`, toDate: "" };
    const d = new Date(`${st.today}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - (range === "1M" ? 1 : range === "3M" ? 3 : 12));
    return { fromDate: d.toISOString().slice(0, 10), toDate: "" };
  }, [st, range, custom]);

  // 1) 평가액 추이: 계좌별로 쌓기. 기록이 없는 날은 그 전 값으로 이어 감
  const trend = useMemo(() => {
    if (!st) return [];
    const ids = accts.map((a) => a.id);
    const dates = [...new Set(ids.flatMap((id) => (st.points[id] ?? []).map((p) => p.date)))].sort();
    const lastVal: Record<string, number> = {};
    const rows: Record<string, number | string>[] = [];
    const byDate = Object.fromEntries(ids.map((id) => [id, new Map((st.points[id] ?? []).map((p) => [p.date, p.total]))]));
    for (const date of dates) {
      for (const id of ids) { const v = byDate[id].get(date); if (v != null) lastVal[id] = v; }
      if (date < fromDate || (toDate && date > toDate)) continue;
      const row: Record<string, number | string> = { date };
      for (const a of accts) { const k = seriesOf(a); row[k] = ((row[k] as number) ?? 0) + (lastVal[a.id] ?? 0); }
      rows.push(row);
    }
    return rows;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, accts, fromDate, toDate]);

  const rets = useMemo(() => {
    const m: Record<string, ReturnPoint[]> = {};
    if (st) for (const a of all) m[a.id] = accountReturns(st.points[a.id] ?? [], (st.retFlows ?? st.flows)?.[a.id] ?? []);
    return m;
  }, [st, all]);
  const combined = useMemo(() => (st ? combinedReturns(accts.map((a) => ({ points: st.points[a.id] ?? [], flows: (st.retFlows ?? st.flows)?.[a.id] ?? [] }))) : []), [st, accts]);
  const firstDate = useMemo(() => (st ? Object.values(st.points).flatMap((l) => l.map((p) => p.date)).sort()[0] ?? "" : ""), [st]);
  const [idx, setIdx] = useState<IndexBars[] | null>(null);
  const [idxErr, setIdxErr] = useState("");
  useEffect(() => {
    if (!firstDate) return;
    let gone = false;
    setIdxErr("");
    fetchJob(`/api/dashboard/indices?start=${firstDate}`, { cache: "no-store" }, undefined, undefined, 60, 2000, "지수 받기")
      .then((r: any) => { if (gone) return; setIdx(r?.indices ?? []); if (!r?.indices?.length) setIdxErr("비교 지수를 받지 못했습니다."); })
      .catch((e) => { if (!gone) { setIdx([]); setIdxErr((e as Error).message); } });
    return () => { gone = true; };
  }, [firstDate]);
  const shown = useMemo(() => period(combined, fromDate, toDate), [combined, fromDate, toDate]);
  const perAcct = useMemo(() => Object.fromEntries(accts.map((a) => [a.id, period(rets[a.id] ?? [], fromDate, toDate)])) as Record<string, PeriodPoint[]>, [accts, rets, fromDate, toDate]);
  const idxStyle: Record<string, { color: string; dash: string }> = { sp500: { color: c.s[6], dash: "6 4" }, kospi: { color: c.s[5], dash: "2 3" } };
  const idxRets = useMemo(() => (idx ?? []).map((x) => ({ key: x.key, name: x.name, rets: indexReturns(shown, x.bars), profits: indexProfits(shown, x.bars), bars: x.bars })), [idx, shown]);
  const compareRows = useMemo(() => {
    if (shown.length < 2) return [];
    const mine = { key: "_all", name: accts.length > 1 ? "내 계좌 합계" : accts[0]?.name ?? "내 계좌", ret: shown.at(-1)!.ret, cagr: annualized(shown), mdd: maxDrawdown(shown), profit: shown.at(-1)!.profit };
    const rows = idxRets.map((x) => {
      const r = x.rets.at(-1);
      if (r == null || x.rets[0] == null) return null;
      const list = shown.map((p, i) => ({ ...p, ret: x.rets[i] ?? 0 }));
      return { key: x.key, name: x.name, ret: r, cagr: annualized(list), mdd: maxDrawdown(list), profit: indexMoney(shown, x.bars)?.profit ?? null };
    }).filter((x) => x != null);
    return [mine, ...rows];
  }, [shown, idxRets, accts]);
  const retChart = useMemo(() => {
    const rows = new Map<string, Record<string, number | string>>();
    const pick = (p: PeriodPoint) => (mode === "ret" ? p.ret : p.profit);
    const put = (key: string, l: PeriodPoint[]) => { for (const p of l) { const r = rows.get(p.date) ?? { date: p.date }; r[key] = pick(p); rows.set(p.date, r); } };
    put("_all", shown);
    if (accts.length > 1) for (const a of accts) put(a.id, perAcct[a.id] ?? []);
    for (const x of idxRets) shown.forEach((p, i) => { const v = mode === "ret" ? x.rets[i] : x.profits[i]; if (v != null) rows.get(p.date)![x.key] = v; });
    return [...rows.values()].sort((x, y) => String(x.date).localeCompare(String(y.date)));
  }, [shown, perAcct, accts, idxRets, mode]);
  const span = shown.length > 1 ? { from: shown[0].date, to: shown.at(-1)!.date } : null;
  const autoU = span ? autoUnit(span.from, span.to) : "M";
  const u = unit ?? autoU;
  const bars = useMemo(() => (shown.length > 1 ? buckets(shown, u) : []), [shown, u]);
  const acctRows = useMemo(() => accts.map((a) => {
    const l = perAcct[a.id] ?? [];
    if (l.length < 2) return { a, ret: null, profit: null, start: null, end: null, flow: null };
    return { a, ret: l.at(-1)!.ret, profit: l.at(-1)!.profit, start: l[0].total, end: l.at(-1)!.total, flow: l.slice(1).reduce((s, p) => s + p.flow, 0) };
  }), [accts, perAcct]);
  // 기간 중 새로 생긴 계좌는 합계 흐름에서 입금으로 잡히므로, 시작 평가액·순입출금은 계좌별 값을 더해 보여 줌
  const sumStart = acctRows.reduce((s, r) => s + (r.start ?? 0), 0);
  const sumFlow = acctRows.reduce((s, r) => s + (r.flow ?? 0), 0);
  const fmtV = (v: number) => (mode === "ret" ? pct(v) : signed(v));
  const lastRet = combined.at(-1);
  const retColor = (v: number) => (v >= 0 ? "var(--bad)" : "var(--accent)");

  // 2) 종목별 비중 (모든 계좌 합침, 상위 10 + 기타 + 현금)
  const weights = useMemo(() => {
    const m = new Map<string, { name: string; value: number; where: Set<string> }>();
    for (const a of accts) for (const h of a.holdings) {
      const x = m.get(h.ticker) ?? { name: h.name, value: 0, where: new Set<string>() };
      x.value += h.value; x.where.add(a.name); m.set(h.ticker, x);
    }
    const list = [...m.entries()].map(([t, x]) => ({ ticker: t, name: x.name, value: x.value, note: [...x.where].join(", ") })).sort((a, b) => b.value - a.value);
    const top = list.slice(0, 10);
    const rest = list.slice(10).reduce((s, x) => s + x.value, 0);
    const rows = [...top, ...(rest > 0 ? [{ ticker: "_rest", name: `그 밖 ${list.length - 10}종목`, value: rest, note: "" }] : []), ...(cash > 0 ? [{ ticker: "_cash", name: "현금(예수금)", value: cash, note: "모든 계좌 합" }] : [])];
    return rows.map((r) => ({ ...r, pct: total > 0 ? (r.value / total) * 100 : 0 }));
  }, [accts, cash, total]);

  // 3) 종목별 평가 손익 (시세를 아는 종목만)
  const pnls = useMemo(() => {
    const m = new Map<string, { name: string; pnl: number; cost: number }>();
    for (const a of accts) for (const h of a.holdings) {
      if (h.price == null) continue;
      const x = m.get(h.ticker) ?? { name: h.name, pnl: 0, cost: 0 };
      x.pnl += h.value - h.qty * h.avgPrice; x.cost += h.qty * h.avgPrice; m.set(h.ticker, x);
    }
    return [...m.values()].map((x) => ({ name: x.name, pnl: Math.round(x.pnl), note: x.cost > 0 ? `수익률 ${pct((x.pnl / x.cost) * 100)}` : "" }))
      .sort((a, b) => b.pnl - a.pnl).slice(0, 12);
  }, [accts]);

  const byAccount = accts.map((a) => ({ name: a.name, value: Math.round(a.total), id: a.id, slot: a.slot, note: total > 0 ? `전체의 ${((a.total / total) * 100).toFixed(1)}%` : "" })).sort((x, y) => y.value - x.value);

  if (auth && !auth.loggedIn) return <main className="app"><Login auth={auth} title="로그인" onDone={() => fetchAuth().then((a) => { setAuth(a); load(); })} /></main>;

  const axis = { tick: { fill: c.t2, fontSize: 11 }, stroke: c.grid };
  const autoAccts = st?.kisMore ?? [];
  const autoCount = autoAccts.length;
  const viewAt = autoAccts.map((k) => k.view?.at).filter((x): x is string => !!x).sort().at(-1);
  const lastDate = st ? Object.values(st.points).flatMap((l) => l.map((p) => p.date)).sort().at(-1) : undefined;

  return (
    <>
      <AppNav title="전체 계좌" sub="자동·수동 계좌 한눈에 보기" />
      <main className="page">
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className="primary" style={{ width: "auto" }} disabled={busy || !st} onClick={refresh}>{busy ? "받는 중…" : "시세·잔고 새로 받기"}</button>
          <span className="help" style={{ margin: 0 }}>
            {viewAt ? `증권사 잔고 ${new Date(viewAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" })} 기준` : autoCount ? "증권사 잔고를 아직 읽지 않았습니다." : "자동 매매 계좌가 설정되지 않았습니다."}
            {st?.prices ? ` · 시세 ${st.prices.at.slice(0, 10)}` : ""}
          </span>
        </div>
        {error && <div className="error">{error}</div>}
        {warn.map((w, i) => <p key={i} className="help" style={{ margin: 0 }}>※ {w}</p>)}
        {autoAccts.filter((a) => a.view?.note).map((a) => <p key={a.id} className="help" style={{ margin: 0 }}>※ {a.name}: {a.view!.note}</p>)}

        {st && all.length > 1 && (
          <div role="group" aria-label="볼 계좌" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button aria-pressed={!picked} onClick={() => savePick(null)} style={chip(!picked)}>전체</button>
            {all.map((a) => {
              const on = !!picked && picked.includes(a.id);
              return (
                <button key={a.id} aria-pressed={on} onClick={() => toggle(a.id)} style={chip(on)}>
                  <i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: on || !picked ? c.s[a.slot] : "var(--border)", marginRight: 6 }} />
                  <span style={{ opacity: on || !picked ? 1 : 0.55 }}>{a.name}</span>
                </button>
              );
            })}
          </div>
        )}

        {st && (
          <div role="group" aria-label="기간" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="help" style={{ margin: 0 }}>기간</span>
            {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
              <button key={r} aria-pressed={range === r} style={chip(range === r)}
                onClick={() => (r === "CUSTOM" && !custom.from ? savePeriod(r, { from: fromDate || firstDate, to: custom.to }) : setRange(r))}>{RANGE_LABEL[r]}</button>
            ))}
            {range === "CUSTOM" && (
              <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                <input type="date" aria-label="시작일" value={custom.from} min={firstDate || undefined} max={custom.to || st.today} onChange={(e) => savePeriod("CUSTOM", { ...custom, from: e.target.value })} style={{ width: "auto", padding: "3px 6px", fontSize: 12 }} />
                <span>~</span>
                <input type="date" aria-label="끝일" value={custom.to} min={custom.from || undefined} max={st.today} onChange={(e) => savePeriod("CUSTOM", { ...custom, to: e.target.value })} style={{ width: "auto", padding: "3px 6px", fontSize: 12 }} />
              </span>
            )}
            {span && <span className="help" style={{ margin: 0 }}>{span.from} ~ {span.to}</span>}
          </div>
        )}

        {!st ? <div className="card"><p className="help">불러오는 중…</p></div> : !all.length ? (
          <div className="card"><p className="help">계좌가 없습니다. <a href="/settings">설정</a>이나 <a href="/accounts">계좌</a>에서 추가하세요.</p></div>
        ) : !accts.length ? (
          <div className="card"><p className="help">볼 계좌를 하나 이상 고르세요.</p></div>
        ) : (
          <>
            <div className="kpis">
              <div className="kpi"><div className="k">전체 평가액</div><div className="v">{won(total)}</div><div className="s">계좌 {accts.length}개{picked ? ` (전체 ${all.length}개 중)` : ""}</div></div>
              <div className="kpi"><div className="k">누적 수익률<Info>입금·출금을 뺀 시간가중 수익률입니다. 첫 기록일의 평가액에서 출발해 매일 평가액 변화를 이어 곱합니다. 수동 계좌의 예수금·보유를 고치면 그 차이가 입출금으로 저절로 기록되고, 한국투자증권 계좌의 입출금은 계좌 화면의 &quot;입금·출금 기록&quot;에 직접 넣으세요(토스증권은 거래내역을 자동으로 가져옵니다).</Info></div>
                <div className="v" style={{ color: lastRet && combined.length > 1 ? retColor(lastRet.ret) : undefined }}>{lastRet && combined.length > 1 ? pct(lastRet.ret) : "–"}</div>
                <div className="s">{combined.length > 1 ? `${combined[0].date}부터` : "기록이 이틀 이상 쌓이면 계산"}</div></div>
              <div className="kpi"><div className="k">보유 종목 평가 손익</div><div className="v" style={{ color: pnl >= 0 ? "var(--bad)" : "var(--accent)" }}>{signed(pnl)}</div><div className="s">{pnlBase > 0 ? `매입 원가 대비 ${pct((pnl / pnlBase) * 100)}` : "시세를 아는 종목이 없음"}</div></div>
              <div className="kpi"><div className="k">현금(예수금)</div><div className="v">{won(cash)}</div><div className="s">{total > 0 ? `현금 비중 ${((cash / total) * 100).toFixed(1)}%` : ""}</div></div>
              <div className="kpi"><div className="k">다음 거래일 할 일</div><div className="v">{todo.length}건</div><div className="s">자동 {todo.filter((x) => x.a.kind === "auto").length} · 직접 {todo.filter((x) => x.a.kind === "manual").length}</div></div>
            </div>

            <div className="card">
              <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>기간 수익률·수익금
                <Info>고른 기간 첫 기록을 0%·0원으로 맞춥니다. 수익률은 입금·출금 효과를 뺀 시간가중 수익률, 수익금은 평가액 변화에서 그 사이 입금·출금을 뺀 금액입니다. 점선은 S&amp;P 500(원화 환산)과 KOSPI입니다. 수익금 보기의 점선과 표의 &quot;같은 입출금이면 손익&quot;은 첫 평가액과 그 뒤 입금·출금을 같은 날 같은 금액으로 지수에 넣고 뺐다면 얻었을 손익입니다. 지수는 배당을 뺀 가격 지수라 조금 낮게 나옵니다.</Info>
                <span role="group" aria-label="보기" style={{ marginLeft: "auto", display: "flex", gap: 4, fontWeight: 400 }}>
                  <button aria-pressed={mode === "ret"} style={chip(mode === "ret")} onClick={() => setMode("ret")}>수익률</button>
                  <button aria-pressed={mode === "profit"} style={chip(mode === "profit")} onClick={() => setMode("profit")}>수익금</button>
                </span>
              </h2>
              {span && (
                <div className="kpis" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 130px), 1fr))", margin: "4px 0 8px" }}>
                  <div className="kpi"><div className="k">기간 수익률</div><div className="v" style={{ fontSize: 20, color: retColor(shown.at(-1)!.ret) }}>{pct(shown.at(-1)!.ret)}</div><div className="s">{compareRows[0]?.cagr != null ? `연평균 ${pct(compareRows[0].cagr)}` : `${span.from} ~ ${span.to}`}</div></div>
                  <div className="kpi"><div className="k">기간 수익금</div><div className="v" style={{ fontSize: 20, color: retColor(shown.at(-1)!.profit) }}>{signed(shown.at(-1)!.profit)}</div><div className="s">입출금 뺀 금액</div></div>
                  <div className="kpi"><div className="k">평가액</div><div className="v" style={{ fontSize: 20 }}>{short(shown.at(-1)!.total)}</div><div className="s">시작 {short(sumStart)}</div></div>
                  <div className="kpi"><div className="k">순입출금</div><div className="v" style={{ fontSize: 20 }}>{sumFlow ? signed(sumFlow) : "없음"}</div><div className="s">기간 안</div></div>
                </div>
              )}
              <div className="legend">
                <span><i style={{ background: "var(--text)", height: 3, width: 14, borderRadius: 2 }} />{accts.length > 1 ? "고른 계좌 합계" : accts[0]?.name}</span>
                {accts.length > 1 && accts.map((a) => <span key={a.id}><i style={{ background: c.s[a.slot], height: 8, width: 8, borderRadius: 2 }} />{a.name}</span>)}
                {idxRets.map((x) => <span key={x.key}><i style={{ height: 0, width: 14, borderTop: `2px dashed ${idxStyle[x.key]?.color ?? c.t3}`, background: "none" }} />{x.name}</span>)}
                {!idx && firstDate && <span className="help" style={{ margin: 0 }}>지수 받는 중…</span>}
              </div>
              {idxErr && <p className="help" style={{ margin: 0 }}>※ {idxErr}</p>}
              {retChart.length < 2 ? <p className="help">기록이 쌓이면 그려집니다.</p> : (
                <div style={{ height: 280 }}>
                  <ResponsiveContainer>
                    <LineChart data={retChart} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={c.grid} vertical={false} />
                      <XAxis dataKey="date" {...axis} minTickGap={50} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis {...axis} width={mode === "ret" ? 52 : 60} domain={["auto", "auto"]} tickFormatter={(v: number) => (mode === "ret" ? `${v.toFixed(0)}%` : short(v))} />
                      <ReferenceLine y={0} stroke={c.t3} />
                      <Tooltip content={<Tip fmt={fmtV} />} />
                      {accts.length > 1 && accts.map((a) => (
                        <Line key={a.id} dataKey={a.id} name={a.name} stroke={c.s[a.slot]} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
                      ))}
                      {idxRets.map((x) => (
                        <Line key={x.key} dataKey={x.key} name={x.name} stroke={idxStyle[x.key]?.color ?? c.t3} strokeWidth={1.5} strokeDasharray={idxStyle[x.key]?.dash ?? "4 3"} dot={false} connectNulls isAnimationActive={false} />
                      ))}
                      <Line dataKey="_all" name={accts.length > 1 ? "합계" : accts[0]?.name} stroke={c.t2} strokeWidth={2.5} dot={retChart.length < 3 ? { r: 4 } : false} connectNulls isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
              {compareRows.length > 1 && (
                <div className="tablewrap" style={{ marginTop: 8 }}><table>
                  <thead><tr><th>{shown[0].date} ~ {shown.at(-1)!.date}</th><th style={{ textAlign: "right" }}>누적</th>{compareRows[0].cagr != null && <th style={{ textAlign: "right" }}>연평균</th>}<th style={{ textAlign: "right" }}>최대 낙폭</th><th style={{ textAlign: "right" }}>같은 입출금이면 손익</th></tr></thead>
                  <tbody>{compareRows.map((r) => (
                    <tr key={r.key} style={r.key === "_all" ? { fontWeight: 600 } : undefined}>
                      <td>{r.name}{r.key !== "_all" && compareRows[0].ret - r.ret !== 0 && <span className="help" style={{ marginLeft: 6, color: retColor(compareRows[0].ret - r.ret) }}>{compareRows[0].ret - r.ret > 0 ? "내가 " : "지수가 "}{Math.abs(compareRows[0].ret - r.ret).toFixed(1)}%p 앞섬</span>}</td>
                      <td style={{ textAlign: "right", color: retColor(r.ret) }}>{pct(r.ret)}</td>
                      {compareRows[0].cagr != null && <td style={{ textAlign: "right" }}>{r.cagr != null ? pct(r.cagr) : "–"}</td>}
                      <td style={{ textAlign: "right" }}>{r.mdd.toFixed(1)}%</td>
                      <td style={{ textAlign: "right", color: r.profit != null ? retColor(r.profit) : undefined }}>{r.profit != null ? signed(r.profit) : "–"}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>

            {bars.length > 0 && (
              <div className="card">
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>{UNIT_LABEL[u]} {mode === "ret" ? "수익률" : "수익금"}
                  <Info>구간마다 그 구간 마지막 기록을 앞 구간 마지막 기록과 견줍니다. 수익금은 입금·출금을 뺀 금액이고, 모두 더하면 기간 수익금과 같습니다.</Info>
                  <span role="group" aria-label="구간" style={{ marginLeft: "auto", display: "flex", gap: 4, fontWeight: 400 }}>
                    {(["D", "W", "M", "Y"] as const).map((k) => <button key={k} aria-pressed={u === k} style={chip(u === k)} onClick={() => setUnit(k === autoU ? null : k)}>{UNIT_LABEL[k].slice(0, 1)}</button>)}
                  </span>
                </h2>
                <div style={{ height: 220 }}>
                  <ResponsiveContainer>
                    <BarChart data={bars.map((b) => ({ ...b, name: bucketName(b.key, u), v: mode === "ret" ? b.ret : b.profit, note: `${b.from} ~ ${b.to}${mode === "ret" ? ` · ${signed(b.profit)}` : ` · ${pct(b.ret)}`}` }))} margin={{ top: 16, right: 12, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={c.grid} vertical={false} />
                      <XAxis dataKey="name" {...axis} minTickGap={8} />
                      <YAxis {...axis} width={mode === "ret" ? 52 : 60} tickFormatter={(v: number) => (mode === "ret" ? `${v.toFixed(0)}%` : short(v))} />
                      <ReferenceLine y={0} stroke={c.t3} />
                      <Tooltip content={<BarTip fmt={fmtV} />} cursor={{ fill: c.grid }} />
                      <Bar dataKey="v" name={mode === "ret" ? "수익률" : "수익금"} radius={3} isAnimationActive={false}>
                        {bars.map((b) => <Cell key={b.key} fill={(mode === "ret" ? b.ret : b.profit) >= 0 ? c.up : c.down} />)}
                        {bars.length <= 16 && <LabelList dataKey="v" position="top" formatter={(v: any) => (mode === "ret" ? `${Number(v).toFixed(1)}` : short(Number(v)))} style={{ fill: c.t2, fontSize: 10 }} />}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {accts.length > 1 && (
                  <div className="tablewrap" style={{ marginTop: 8 }}><table>
                    <thead><tr><th>계좌 ({span!.from} ~ {span!.to})</th><th style={{ textAlign: "right" }}>수익률</th><th style={{ textAlign: "right" }}>수익금</th><th style={{ textAlign: "right" }}>시작 평가액</th><th style={{ textAlign: "right" }}>끝 평가액</th><th style={{ textAlign: "right" }}>순입출금</th></tr></thead>
                    <tbody>
                      {acctRows.map((r) => (
                        <tr key={r.a.id}>
                          <td><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: c.s[r.a.slot], marginRight: 6 }} />{r.a.name}</td>
                          <td style={{ textAlign: "right", color: r.ret != null ? retColor(r.ret) : undefined }}>{r.ret != null ? pct(r.ret) : "–"}</td>
                          <td style={{ textAlign: "right", color: r.profit != null ? retColor(r.profit) : undefined }}>{r.profit != null ? signed(r.profit) : "–"}</td>
                          <td style={{ textAlign: "right" }}>{r.start != null ? won(r.start) : "–"}</td>
                          <td style={{ textAlign: "right" }}>{r.end != null ? won(r.end) : "–"}</td>
                          <td style={{ textAlign: "right" }}>{r.flow ? signed(r.flow) : "–"}</td>
                        </tr>
                      ))}
                      <tr style={{ fontWeight: 600 }}>
                        <td>합계</td>
                        <td style={{ textAlign: "right", color: retColor(shown.at(-1)!.ret) }}>{pct(shown.at(-1)!.ret)}</td>
                        <td style={{ textAlign: "right", color: retColor(shown.at(-1)!.profit) }}>{signed(shown.at(-1)!.profit)}</td>
                        <td style={{ textAlign: "right" }}>{won(sumStart)}</td>
                        <td style={{ textAlign: "right" }}>{won(shown.at(-1)!.total)}</td>
                        <td style={{ textAlign: "right" }}>{sumFlow ? signed(sumFlow) : "–"}</td>
                      </tr>
                    </tbody>
                  </table></div>
                )}
              </div>
            )}

            <div className="card">
              <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>평가액 추이
              </h2>
              <div className="legend">{seriesKeys.map((k) => <span key={k}><i style={{ background: c.s[slotOf(k)], height: 8, width: 8, borderRadius: 2 }} />{seriesName(k)}</span>)}</div>
              {trend.length < 2 ? <p className="help">기록이 쌓이면 그려집니다{lastDate ? ` (마지막 ${lastDate})` : ""}.</p> : (
                <div style={{ height: 300 }}>
                  <ResponsiveContainer>
                    <AreaChart data={trend} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={c.grid} vertical={false} />
                      <XAxis dataKey="date" {...axis} minTickGap={50} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis {...axis} width={56} tickFormatter={short} />
                      <Tooltip content={<Tip total />} />
                      {seriesKeys.map((k) => (
                        <Area key={k} dataKey={k} name={seriesName(k)} stackId="1" type="linear" stroke={c.surface} strokeWidth={2} fill={c.s[slotOf(k)]} fillOpacity={0.85} isAnimationActive={false} />
                      ))}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 16 }}>
              <div className="card">
                <h2>계좌별 평가액</h2>
                <div style={{ height: Math.max(120, byAccount.length * 40 + 20) }}>
                  <ResponsiveContainer>
                    <BarChart data={byAccount} layout="vertical" margin={{ top: 0, right: 64, bottom: 0, left: 0 }} barCategoryGap={8}>
                      <XAxis type="number" hide />
                      <YAxis type="category" dataKey="name" {...axis} width={120} tickLine={false} />
                      <Tooltip content={<BarTip />} cursor={{ fill: c.grid }} />
                      <Bar dataKey="value" name="평가액" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                        {byAccount.map((a) => <Cell key={a.id} fill={c.s[a.slot]} />)}
                        <LabelList dataKey="value" position="right" formatter={(v: any) => short(Number(v))} style={{ fill: c.t2, fontSize: 11 }} />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="card">
                <h2>자산 구성 (종목별 비중)<Info>회색은 현금입니다.</Info></h2>
                {!weights.length ? <p className="help">보유 종목이 없습니다.</p> : (
                  <div style={{ height: Math.max(120, weights.length * 28 + 20) }}>
                    <ResponsiveContainer>
                      <BarChart data={weights} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }} barCategoryGap={6}>
                        <XAxis type="number" hide domain={[0, "dataMax"]} />
                        <YAxis type="category" dataKey="name" {...axis} width={120} tickLine={false} />
                        <Tooltip content={<BarTip fmt={(v: number) => `${v.toFixed(1)}%`} />} cursor={{ fill: c.grid }} />
                        <Bar dataKey="pct" name="비중" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                          {weights.map((w) => <Cell key={w.ticker} fill={w.ticker === "_cash" ? c.t3 : c.s[0]} />)}
                          <LabelList dataKey="pct" position="right" formatter={(v: any) => `${Number(v).toFixed(1)}%`} style={{ fill: c.t2, fontSize: 11 }} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="card">
                <h2>종목별 평가 손익</h2>
                {!pnls.length ? <p className="help">시세를 아는 보유 종목이 없습니다.</p> : (
                  <div style={{ height: Math.max(120, pnls.length * 28 + 20) }}>
                    <ResponsiveContainer>
                      <BarChart data={pnls} layout="vertical" margin={{ top: 0, right: 64, bottom: 0, left: 0 }} barCategoryGap={6}>
                        <XAxis type="number" hide domain={[(lo: number) => Math.min(0, lo), (hi: number) => Math.max(0, hi)]} />
                        <YAxis type="category" dataKey="name" {...axis} width={120} tickLine={false} />
                        <ReferenceLine x={0} stroke={c.t3} />
                        <Tooltip content={<BarTip fmt={signed} />} cursor={{ fill: c.grid }} />
                        <Bar dataKey="pnl" name="평가 손익" radius={4} isAnimationActive={false}>
                          {pnls.map((p, i) => <Cell key={i} fill={p.pnl >= 0 ? c.up : c.down} />)}
                          <LabelList dataKey="pnl" content={(p: any) => {
                            const v = Number(p.value), r = Math.max(p.x, p.x + p.width);
                            // 손실 막대는 0 선 왼쪽으로 짧게 그려지므로 글자는 0 선 오른쪽에 (종목 이름과 겹치지 않게)
                            return <text x={r + 4} y={p.y + p.height / 2} dy={4} textAnchor="start" fontSize={11} fill={c.t2}>{short(v)}</text>;
                          }} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                
              </div>
            </div>

            <div className="card">
              <h2>다음 거래일 할 일</h2>
              {!todo.length ? <p className="help">모든 계좌가 보유 유지입니다.</p> : (
                <div className="tablewrap"><table>
                  <thead><tr><th>계좌</th><th>방식</th><th>구분</th><th>종목</th><th>수량</th><th>금액(종가)</th><th>이유</th><th>계산일</th></tr></thead>
                  <tbody>{todo.map(({ a, o, runDate }, i) => (
                    <tr key={i}>
                      <td><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: c.s[a.slot], marginRight: 6 }} />{a.name}</td>
                      <td><a href={`/accounts?id=${a.id}`}>{a.kind === "auto" ? "자동 주문" : "직접 주문"}</a></td>
                      <td style={{ color: o.side === "buy" ? "var(--bad)" : "var(--accent)", fontWeight: 600 }}>{o.side === "buy" ? "매수" : "매도"}</td>
                      <td>{o.name} <span className="help">{o.ticker}</span></td><td>{o.qty.toLocaleString("ko-KR")}주</td><td>{won(o.amount)}</td><td>{o.note ?? ""}</td><td>{runDate}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>

            <div className="card">
              <h2 style={{ display: "flex", alignItems: "center" }}>계좌 표
                <button style={{ marginLeft: "auto", fontWeight: 400 }} onClick={() => setTable(!table)}>{table ? "종목까지 접기" : "종목까지 펼치기"}</button>
              </h2>
              <div className="tablewrap"><table>
                <thead><tr><th>계좌</th><th>증권사</th><th>전략</th><th>평가액</th><th>예수금</th><th>평가 손익</th><th>누적 수익률</th><th>비중</th></tr></thead>
                <tbody>{accts.map((a) => {
                  const known = a.holdings.filter((h) => h.price != null);
                  const p = known.reduce((s, h) => s + h.value - h.qty * h.avgPrice, 0);
                  return [
                    <tr key={a.id}>
                      <td><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: c.s[a.slot], marginRight: 6 }} /><a href={`/accounts?id=${a.id}`}><b>{a.name}</b></a></td>
                      <td>{a.broker}</td><td>{a.plan ?? "–"}</td><td>{won(a.total)}</td><td>{won(a.cash)}</td>
                      <td style={{ color: p >= 0 ? "var(--bad)" : "var(--accent)" }}>{known.length ? signed(p) : "–"}</td>
                      {(() => { const r = rets[a.id] ?? []; const l = r.at(-1); return <td style={{ color: l && r.length > 1 ? retColor(l.ret) : undefined }}>{l && r.length > 1 ? <>{pct(l.ret)} <span className="help">{r[0].date.slice(2)}~</span></> : "–"}</td>; })()}
                      <td>{total > 0 ? `${((a.total / total) * 100).toFixed(1)}%` : "–"}</td>
                    </tr>,
                    ...(table ? a.holdings.map((h) => (
                      <tr key={a.id + h.ticker} style={{ fontSize: 12, color: "var(--text-2)" }}>
                        <td style={{ paddingLeft: 24 }}>{h.name} <span className="help">{h.ticker}</span></td><td>{h.qty.toLocaleString("ko-KR")}주</td><td>평균 {won(h.avgPrice)}</td>
                        <td>{won(h.value)}</td><td>{h.price != null ? `종가 ${won(h.price)}` : "시세 없음"}</td>
                        <td>{h.price != null ? `${signed(h.value - h.qty * h.avgPrice)} (${pct((h.price / h.avgPrice - 1) * 100)})` : "–"}</td>
                        <td></td>
                        <td>{total > 0 ? `${((h.value / total) * 100).toFixed(1)}%` : ""}</td>
                      </tr>
                    )) : []),
                  ];
                })}</tbody>
              </table></div>
            </div>
          </>
        )}
      </main>
    </>
  );
}
