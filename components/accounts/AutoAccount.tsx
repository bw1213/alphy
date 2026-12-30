"use client";

import { useCallback, useEffect, useState } from "react";
import Login, { fetchAuth, type AuthState } from "@/components/Login";
import { splitCodes } from "@/components/StockSearch";
import type { SavedStrategy } from "@/lib/strategies/library";
import type { EveningReport } from "@/lib/auto/evening";
import type { MorningDay } from "@/lib/auto/morning";
import type { IntradayDay } from "@/lib/auto/intraday";
import { fetchJob } from "@/lib/client/fetchData";
import type { PerfPoint, PerfSummary } from "@/lib/auto/perf";
import type { KisView } from "@/lib/manual/value";
import type { DayOrder } from "@/lib/kis/orders";
import type { DayInfo } from "@/lib/market/holidays";
import Info from "@/components/Info";
import { HoldingsCard, LogCard, StrategyFields, TelegramCard, pct, signed, won, type TgState } from "@/components/accounts/AccountParts";
import AppNav from "@/components/AppNav";
import AccountList from "@/components/AccountList";
import AccountReturn from "@/components/accounts/AccountReturn";
import Ledger from "@/components/accounts/Ledger";
import { marketOf, planMarkets } from "@/lib/auto/session";

interface PlanView {
  label: string; kind: "builtin" | "cycle" | "builder" | "custom"; strategyName: string | null; builtin: string | null;
  tickers: string[]; startDate: string; enabled: boolean; intraday?: boolean; flows?: boolean; park?: boolean; sellOthers?: boolean; updatedAt: string;
}
interface AutoState {
  acct?: string; acctName?: string; broker?: string;
  plan: PlanView | null; log: EveningReport[]; eveningTime: string; owner: boolean; today: string;
  lastEvening: { date: string; attempts: number; done: boolean } | null;
  lastMix?: { date: string; attempts: number; done: boolean } | null;
  limit: { realBudget: number; maxLoss: number }; account: "real" | "mock";
  times: { morning: string; cutoff: string }; days: MorningDay[]; intradayDays?: IntradayDay[]; market?: "KR" | "US"; markets?: ("KR" | "US")[]; mixTime?: string;
  perf: { base: { date: string; total: number } | null; env: "real" | "mock"; points: PerfPoint[]; summary: PerfSummary | null } | null;
  real: { confirmedAt: string | null; lock: string | null; mockDays: number; telegram: boolean };
  accountView?: KisView | null;
  calendar?: CalendarView;
}
const ST = { waiting: "대기", placed: "주문됨", partial: "일부 체결", filled: "체결", cancelled: "취소", failed: "실패", skipped: "건너뜀" } as const;


async function post(url: string, body: unknown) {
  return fetchJob(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

const money = (m: "KR" | "US" | undefined, n: number) => (m === "US" ? `$${n.toFixed(2)}` : won(n));

function PerfChart({ points, base }: { points: PerfPoint[]; base: number }) {
  if (points.length < 2) return null;
  const W = 640, H = 180, L = 44, R = 8, T = 8, B = 20;
  const a = points.map((p) => (p.pnl == null ? null : (p.pnl / base) * 100));
  const all = [...a.filter((x): x is number => x != null), 0];
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
  const x = (i: number) => L + (i / (points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (vals: (number | null)[]) => vals.map((v, i) => (v == null ? "" : `${i === 0 || vals[i - 1] == null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto" }} role="img" aria-label="계좌 손익 추이">
        {[lo, 0, hi].map((v, i) => (
          <g key={i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--grid, #ddd)" strokeDasharray={v === 0 ? "" : "3 3"} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity="0.6">{v.toFixed(1)}%</text></g>
        ))}
        <text x={L} y={H - 4} fontSize="11" fill="currentColor" opacity="0.6">{points[0].date}</text>
        <text x={W - R} y={H - 4} textAnchor="end" fontSize="11" fill="currentColor" opacity="0.6">{points.at(-1)!.date}</text>
        <path d={line(a)} fill="none" stroke="var(--series-1, #2a78d6)" strokeWidth="2" />
      </svg>
    </div>
  );
}

const kstTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

interface OrdersView { env: "real" | "mock"; market: "KR" | "US"; date: string; at: string; orders: (DayOrder & { market?: "KR" | "US" })[] }
const hhmm = (t: string) => (t.length >= 4 ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : t);

function OrdersCard({ st }: { st: AutoState }) {
  const [v, setV] = useState<OrdersView | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/auto?orders=1&acct=${encodeURIComponent(st.acct ?? "kis")}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setV(j);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60_000);
    return () => clearInterval(t);
  }, [load]);
  const m = v?.market ?? st.market;
  const todays = (st.intradayDays ?? []).filter((d) => d.date === st.today && !d.done);
  const watching = todays.length ? todays.flatMap((d) => d.levels) : null;
  const lastSeen = (t: string) => todays.find((d) => d.last?.[t])?.last?.[t];
  const lastOk = st.log.find((r) => r.status === "ok");
  const next = !watching && lastOk?.intraday ? lastOk.sellLevels : [];
  const open = v?.orders.filter((o) => o.openQty > 0 && !o.cancelled).length ?? 0;
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>주문 현황{v ? ` (${v.env === "real" ? "실전" : "모의투자"})` : ""}
        <Info>증권사에서 읽은 내역입니다 (화면을 보는 동안 1분마다 다시 읽음). 체결되면 텔레그램으로도 알려 드립니다.</Info>
        <span style={{ marginLeft: "auto" }}><button disabled={busy} onClick={load}>{busy ? "읽는 중…" : "새로 읽기"}</button></span>
      </h2>
      <b style={{ fontSize: 13 }}>오늘 증권사 주문{v ? ` · ${v.date}${open ? ` · 체결 기다리는 주문 ${open}건` : ""}` : ""}</b>
      {err && <div className="error" style={{ marginTop: 6 }}>{err}</div>}
      {!v ? (!err && <p className="help">읽는 중…</p>) : (
        <div className="tablewrap" style={{ marginTop: 6 }}><table>
          <thead><tr><th>시각</th><th>구분</th><th>종목</th><th>주문</th><th>체결</th><th>남은 수량</th><th>상태</th></tr></thead>
          <tbody>
            {v.orders.length === 0 && <tr><td colSpan={7} className="empty">오늘 낸 주문이 없습니다</td></tr>}
            {v.orders.map((o) => {
              const state = o.cancelled ? "취소" : o.openQty === 0 && o.filledQty > 0 ? "체결 완료" : o.filledQty > 0 ? "일부 체결" : "체결 대기";
              return (
                <tr key={o.orderNo}>
                  <td>{hhmm(o.time)}</td>
                  <td style={{ color: o.side === "buy" ? "var(--bad)" : "var(--accent)" }}>{o.side === "buy" ? "매수" : "매도"}</td>
                  <td>{o.name || o.code} <span className="help">{o.code}</span></td>
                  <td>{o.qty.toLocaleString("ko-KR")}주 · {o.price > 0 ? money(o.market ?? m, o.price) : "시장가"}</td>
                  <td>{o.filledQty > 0 ? `${o.filledQty.toLocaleString("ko-KR")}주 · 평균 ${money(o.market ?? m, o.avgPrice)}` : "-"}</td>
                  <td>{o.openQty > 0 && !o.cancelled ? `${o.openQty.toLocaleString("ko-KR")}주` : "-"}</td>
                  <td>{state}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}
      {v && <p className="help">{kstTime(v.at)} 기준</p>}
      {(watching?.length || next.length) ? (
        <>
          <b style={{ fontSize: 13 }}>{watching ? "오늘 장중 매도 대기 가격 (지켜보는 중)" : "다음 거래일 장중 매도 대기 가격"}</b>
          <Info>이 가격들은 증권사에 미리 걸어 둔 주문이 아닙니다. 알피가 장중에 현재가를 지켜보다가 닿으면 그때 시장가로 팔고, 그 주문이 위 &quot;오늘 증권사 주문&quot;에 나타납니다.</Info>
          <div className="tablewrap" style={{ marginTop: 6 }}><table>
            <thead><tr><th>종목</th><th>매도 가격</th><th>수량</th><th>지금 가격</th><th>규칙</th></tr></thead>
            <tbody>{(watching ?? next).map((l, i) => (
              <tr key={i}><td>{l.name}</td><td>{l.usd ? money("US", l.usd) : won(l.price)} {l.kind === "take_profit" ? "이상" : "이하"}</td><td>{l.qty ? `${l.qty.toLocaleString("ko-KR")}주` : "전부"}</td>
                <td>{watching && lastSeen(l.ticker) ? `${money(marketOf(l.ticker), lastSeen(l.ticker)!.price)} (${lastSeen(l.ticker)!.at})` : `${won(l.close)} (종가)`}</td><td>{l.label}</td></tr>
            ))}</tbody>
          </table></div>
        </>
      ) : null}
    </div>
  );
}

interface CalendarView {
  markets: { market: "KR" | "US"; today: DayInfo; upcoming: DayInfo[] }[];
  krFetchedAt: string | null; krError: string | null; krBy?: string | null;
  usFetchedAt?: string | null; usError?: string | null; usBy?: string | null; extra: { KR: string[]; US: string[] }; late: string[];
}

const MK = { KR: "한국", US: "미국" } as const;
const DOWS = "일월화수목금토";
const dayLabel = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}(${DOWS[new Date(`${d}T00:00:00Z`).getUTCDay()]})`;
const dayNote = (t: DayInfo) => (t.openAt ? `${t.openAt} 개장${t.closeAt ? `·${t.closeAt} 마감` : ""}` : t.closeAt ? `${t.closeAt} 조기 마감` : t.name ?? "휴장");

function HolidayCard({ cal, markets, owner, busy, onSave, onRefresh }: {
  cal: CalendarView; markets: ("KR" | "US")[]; owner: boolean; busy: boolean;
  onSave: (v: { KR: string; US: string; late: string }) => void; onRefresh: () => void;
}) {
  const [extra, setExtra] = useState({ KR: cal.extra.KR.join(", "), US: cal.extra.US.join(", "), late: cal.late.join(", ") });
  const shown = cal.markets.filter((m) => markets.includes(m.market));
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>휴장일
        <Info>휴장일에는 아침 주문·장중 매도를 하지 않습니다. 한국·미국 장 운영(휴장일·개장·마감 시각)을 하루 한 번 토스증권에서 받고, 안 되면 한국투자증권(한국 휴장일만)에서 받습니다. 둘 다 못 받은 날은 한국 공휴일·NYSE 규칙으로 판단합니다. 갑작스러운 임시 휴장은 아래에 직접 넣으세요. 한국 장이 09:01 에도 거래가 없으면(수능일·전산 장애) 그날은 10:00 개장·16:30 마감으로 보고 체결 확인·취소·감시를 늦춥니다. 미리 아는 날은 "늦게 여는 날"에 넣으세요.</Info>
      </h2>
      {shown.map((m) => (
        <div key={m.market} style={{ marginBottom: 8 }}>
          <p style={{ margin: "4px 0" }}><b>{MK[m.market]}</b> 오늘 {m.today.open ? (m.today.closeAt || m.today.openAt ? `장 열림 · ${dayNote(m.today)}` : "장 열림") : `휴장${m.today.name ? ` · ${m.today.name}` : ""}`}</p>
          <p className="help" style={{ margin: 0 }}>{m.upcoming.length ? m.upcoming.slice(0, 6).map((t) => `${dayLabel(t.date)} ${dayNote(t)}`).join(" · ") : "45일 안에 휴장일 없음"}</p>
        </div>
      ))}
      {markets.includes("KR") && <p className="help">{cal.krError ? cal.krError : cal.krFetchedAt ? `한국 장 운영 조회 ${kstTime(cal.krFetchedAt)}${cal.krBy ? ` (${cal.krBy})` : ""}` : "한국 휴장일은 아직 조회 전입니다."}</p>}
      {markets.includes("US") && <p className="help">{cal.usError ? cal.usError : cal.usFetchedAt ? `미국 장 운영 조회 ${kstTime(cal.usFetchedAt)}${cal.usBy ? ` (${cal.usBy})` : ""}` : "미국은 NYSE 휴장·조기 마감 규칙으로 판단합니다."}</p>}
      {owner && (
        <>
          <div className="row" style={{ marginTop: 8 }}>
            <label className="f">한국 임시 휴장일<input value={extra.KR} placeholder="2026-12-30" onChange={(e) => setExtra({ ...extra, KR: e.target.value })} /></label>
            <label className="f">미국 임시 휴장일<input value={extra.US} placeholder="2026-12-24" onChange={(e) => setExtra({ ...extra, US: e.target.value })} /></label>
          </div>
          <label className="f" style={{ marginTop: 8 }}>한국 늦게 여는 날 (10:00~16:30)<input value={extra.late} placeholder="2027-11-18" onChange={(e) => setExtra({ ...extra, late: e.target.value })} /></label>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            <button disabled={busy} onClick={() => onSave(extra)}>저장</button>
            <button disabled={busy} onClick={onRefresh}>휴장일 다시 받기</button>
          </div>
        </>
      )}
    </div>
  );
}

export default function AutoAccount({ acct = "kis", onSwitch, onAdd }: { acct?: string; onSwitch?: (id: string) => void; onAdd?: () => void }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [st, setSt] = useState<AutoState | null>(null);
  const [tg, setTg] = useState<TgState | null>(null);
  const [lib, setLib] = useState<SavedStrategy[]>([]);
  const [form, setForm] = useState({ strategy: "", tickers: "", startDate: "", enabled: true, intraday: true, flows: true, park: true, sellOthers: false });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [time, setTime] = useState("");
  const [mt, setMt] = useState({ morning: "", cutoff: "" });
  const [stopAsk, setStopAsk] = useState(false);
  const [realPw, setRealPw] = useState("");
  const [editing, setEditing] = useState(false);
  const [retKey, setRetKey] = useState(0);

  const load = useCallback(async () => {
    const [a, t, l] = await Promise.all([
      fetch(`/api/auto?acct=${encodeURIComponent(acct)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/telegram", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/strategies", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
    ]);
    if (a) {
      setSt(a); setTime(a.eveningTime); setMt(a.times);
      const p: PlanView | null = a.plan;
      if (p) setForm({ strategy: p.builtin ? `builtin:${p.builtin}` : `saved:${p.strategyName}`, tickers: p.tickers.join(", "), startDate: p.startDate, enabled: p.enabled, intraday: p.intraday !== false, flows: p.flows !== false, park: p.park !== false, sellOthers: p.sellOthers === true });
      else setForm((f) => ({ ...f, startDate: f.startDate || a.today }));
    }
    if (t) setTg(t);
    if (Array.isArray(l)) setLib(l);
  }, [acct]);

  useEffect(() => { fetchAuth().then((a) => { setAuth(a); if (a.loggedIn) load(); }).catch(() => setError("로그인 상태를 읽지 못했습니다")); }, [load]);

  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(name); setError(""); setMsg("");
    try { await fn(); if (done) setMsg(done); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };

  const picked = form.strategy.startsWith("saved:") ? lib.find((s) => `saved:${s.name}` === form.strategy) : null;
  const mixed = (st?.markets?.length ?? 0) > 1;
  const v = st?.accountView ?? null;
  const brokerName = st?.broker === "toss" ? "토스증권" : "한국투자증권";

  const dayRow = (d: MorningDay) => (
    <details key={d.date + (d.market ?? "")} open={d.date === st?.today} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }}>
      <summary style={{ cursor: "pointer", fontSize: 13 }}><b>{d.date}</b>{d.market === "US" ? " 미국" : ""} · {d.env === "real" ? "실전" : "모의"} · {({ placed: "진행 중", buying: "매도 체결 기다림", done: "끝남", skipped: "주문 안 함", stopped: "긴급 정지" } as const)[d.phase]}{d.reason ? ` · ${d.reason}` : ""}</summary>
      {d.items.length > 0 && (
        <div className="tablewrap" style={{ marginTop: 6 }}><table>
          <thead><tr><th>구분</th><th>종목</th><th>수량</th><th>상태</th><th>체결</th></tr></thead>
          <tbody>{d.items.map((it, i) => (
            <tr key={i}>
              <td style={{ color: it.side === "buy" ? "var(--bad)" : "var(--accent)" }}>{it.side === "buy" ? "매수" : "매도"}</td>
              <td>{it.name} <span className="help">{it.ticker}</span>{it.note ? <div className="help">{it.note}</div> : null}</td>
              <td>{it.qty}주</td>
              <td>{ST[it.status]}{it.error ? <div className="help">{it.error}</div> : null}</td>
              <td>{it.filledQty > 0 ? `${it.filledQty}주 · ${money(d.market, it.avgPrice)}` : ""}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {d.log.length > 0 && <ul className="help" style={{ margin: "6px 0 0", paddingLeft: 18, overflowWrap: "anywhere" }}>{d.log.slice(-8).map((l, i) => <li key={i}>{l.replace(/ \(주문번호 [^)]*\)/, "")}</li>)}</ul>}
    </details>
  );

  if (auth && !auth.loggedIn) return <main className="app"><Login auth={auth} title="로그인" onDone={() => fetchAuth().then((a) => { setAuth(a); load(); })} /></main>;

  return (
    <>
      <AppNav title="계좌" sub="평일 저녁 계산 · 텔레그램 알림" />
      <main className="app">
        <section className="stack">
          <AccountList current={acct} onPick={onSwitch} onAdd={onAdd} />
          <AccountReturn id={acct} reload={retKey} />
          {st && (editing || !st.plan) && (
            <div className="card">
              <h2>전략 고치기 · {st.acctName ?? brokerName}<Info>계좌 이름·앱 키·실전/모의는 <a href="/settings">설정</a>에서 바꿉니다.</Info></h2>
              <StrategyFields form={form} setForm={setForm} lib={lib} today={st.today} current={st.plan?.strategyName}>
            {planMarkets({ tickers: picked?.universe?.mode === "list" ? splitCodes(picked.universe.tickers) : splitCodes(form.tickers) }).length > 1 && (
              <p className="help" style={{ marginTop: 10 }}>한국·미국 섞은 운용<Info>미국 장이 끝난 뒤 한국 시간 아침 {st?.mixTime ?? "07:00"}에 계산하고, 한국 종목은 한국 장에, 미국 종목은 그날 밤 미국 장에 주문합니다. {st?.broker === "toss" ? "토스증권은 자동 환전이 없어 미국 주식을 사려면 달러 예수금이 있어야 합니다 (모자라면 그 매수는 다음 장으로 미뤄짐)." : "한국 주식을 판 돈으로 미국 주식을 바로 사려면 한국투자증권 통합증거금 신청이 필요합니다 (안 하면 그 매수는 다음 장으로 미뤄짐)."}</Info></p>
            )}
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={typeof picked?.intraday === "boolean" ? picked.intraday : form.intraday} disabled={typeof picked?.intraday === "boolean"} onChange={(e) => setForm({ ...form, intraday: e.target.checked })} /> 장중 실시간 매도 (손절·익절·하락 매도 가격에 장중에 닿으면 바로 팖){typeof picked?.intraday === "boolean" && " · 내 전략 설정"}
              <Info>끄면 종가 확인 후 다음 날 아침에 팝니다.</Info>
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.flows} onChange={(e) => setForm({ ...form, flows: e.target.checked })} /> 입출금을 전략에 반영
              <Info>운용 시작일 뒤 이 계좌에 기록된 입금·출금(누적 수익률 카드의 입출금)을 전략에 쓰는 금액에 넣습니다. 입금하면 다음 리밸런싱 날 전략 비중대로 사고, 출금하면 그만큼 팝니다. 끄면 입출금은 전략 밖 돈으로 봅니다.</Info>
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.park} onChange={(e) => setForm({ ...form, park: e.target.checked })} /> 남는 현금은 금리 ETF에
              <Info>전략 종목에 금리 ETF가 있으면 리밸런싱 날 남는 비중과 그 사이 생긴 현금(입금·분배금 등)을 그 ETF로 삽니다.</Info>
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.sellOthers} onChange={(e) => setForm({ ...form, sellOthers: e.target.checked })} /> 직접 산 다른 종목도 리밸런싱 날 팔기
              <Info>전략이 담았다가 목록에서 빠진 종목은 이 설정과 상관없이 리밸런싱 날 팝니다. 켜면 직접 산 종목까지 모두 팔고 계좌 전체를 전략대로 맞춥니다.</Info>
            </label>
              </StrategyFields>
            <div className="btns" style={{ marginTop: 12 }}>
              <button className="primary" disabled={!!busy || !form.strategy} onClick={() => act("save", () => post("/api/auto", { acct, action: "save", ...form }), "저장했습니다. 보관함에서 전략을 고쳐도 여기서 다시 저장해야 운용에 반영됩니다.").then(() => setEditing(false))}>{busy === "save" ? "저장 중…" : "저장"}</button>
              {st?.plan && <button disabled={!!busy} onClick={() => act("del", () => post("/api/auto", { acct, action: "delete" }), "운용 전략을 지웠습니다.")}>운용 그만두기</button>}
              {st?.plan && <button disabled={!!busy} onClick={() => setEditing(false)}>닫기</button>}
            </div>
            <p className="help">주문 계좌: {st.account === "real" ? "실전" : "모의투자"} · 손실 한도 {st.limit.maxLoss ? `-${st.limit.maxLoss}%` : "없음"}{st.account === "real" ? ` · 실전 운용 금액 상한 ${st.limit.realBudget ? won(st.limit.realBudget) : "없음"}` : ""} (<a href="/settings">설정</a>)</p>
            </div>
          )}
          {error && <div className="error">{error}</div>}
          {msg && <p className="help" style={{ color: "var(--good)" }}>{msg}</p>}
        </section>

        <section className="stack">
          {st && (
            <HoldingsCard name={st.acctName ?? brokerName} sub={`${brokerName} · 자동 주문 · ${st.account === "real" ? "실전" : "모의투자"}`}
              rows={v ? v.positions.map((p) => ({ ticker: p.ticker, name: p.name, qty: p.qty, avgPrice: p.avgPrice, price: p.price || null })) : null}
              cash={v?.cash ?? 0} total={v?.total ?? 0} at={v ? `${kstTime(v.at)} 증권사 잔고` : ""} note={v?.note}
              plan={st.plan} busy={!!busy} refreshing={busy === "account"} editLabel="전략 고치기"
              onRefresh={() => act("account", () => post("/api/dashboard", { action: "refresh" }))} onEdit={() => setEditing(true)} />
          )}
          <LogCard title={mixed ? "계산 결과" : "저녁 계산 결과"} mode="auto" log={st?.log ?? []} busy={!!busy} canRun={!!st?.plan} running={busy === "run"} tgLinked={!!tg?.linked}
            info={mixed ? <>섞은 운용은 한국 시간 아침 {st?.mixTime ?? "07:00"}에 계산합니다.</> : undefined}
            onRun={(notify) => act("run", () => post("/api/auto", { acct, action: "run", notify }))}
            lastAuto={(() => { const l = mixed ? st?.lastMix : st?.lastEvening; return l ? `마지막 자동 계산: ${l.date} (${l.done ? "완료" : `시도 ${l.attempts}번`})` : undefined; })()}
            extra={<button disabled={!!busy || !st?.plan} title="지금 운용 전략을 저장하기 전의 저녁 계산 기록과 끝난 아침 주문·장중 감시 기록을 지웁니다 (진행 중인 주문은 남김)" onClick={() => { if (confirm("지금 운용 전략을 저장하기 전의 기록과 끝난 주문·감시 기록을 지울까요? 되돌릴 수 없습니다.")) act("clear", () => post("/api/auto", { acct, action: "clear" }), "지난 기록을 지웠습니다."); }}>{busy === "clear" ? "지우는 중…" : "지난 기록 지우기"}</button>} />
          {st?.plan && <OrdersCard st={st} />}
          <div className="card">
            <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>{(st?.markets?.length ?? 0) > 1 ? "자동 주문" : "아침 자동 주문"}
              <Info>
                {(st?.markets ?? [st?.market ?? "KR"]).includes("KR") && <>{(st?.markets?.length ?? 0) > 1 ? "한국 종목: " : ""}평일 {st?.times.morning ?? "08:40"} {st?.account === "real" ? "실전" : "모의투자"} 계좌로 주문, {st?.times.cutoff ?? "10:00"}에 미체결 취소. </>}
                {(st?.markets ?? [st?.market ?? "KR"]).includes("US") && <>{(st?.markets?.length ?? 0) > 1 ? "미국 종목: " : ""}미국 장 시작(뉴욕 09:32)에 현재가 ±1% 지정가로 내고 10:30에 미체결을 취소합니다. 시각·가격은 뉴욕·달러 기준.</>}
              </Info>
              <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                {!stopAsk ? <button disabled={!!busy || (!st?.plan?.enabled && !st?.days.some((d) => d.date === st.today && ["placed", "buying"].includes(d.phase)))} onClick={() => setStopAsk(true)}>긴급 정지</button> : (
                  <>
                    <button className="primary" disabled={!!busy} onClick={() => act("stop", () => post("/api/auto", { acct, action: "stop" }), "자동 매매를 멈추고 오늘 남은 자동 주문을 취소했습니다.").then(() => setStopAsk(false))}>정말 멈추기</button>
                    <button onClick={() => setStopAsk(false)}>아니요</button>
                  </>
                )}
              </span>
            </h2>
            {!st?.days.length ? <p className="help">아직 주문 기록이 없습니다.</p> : (() => {
              const recent = st.days.filter((d) => d.date === st.days[0].date);
              const past = st.days.slice(recent.length, 6);
              return (
                <>
                  {recent.map(dayRow)}
                  {past.length > 0 && (
                    <details style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                      <summary className="help" style={{ cursor: "pointer" }}>지난 주문 {past.length}건</summary>
                      {past.map(dayRow)}
                    </details>
                  )}
                </>
              );
            })()}
          </div>
          <div className="card">
            <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>성과: 실제 계좌 손익
              <Info>입금·출금은 이 화면 누적 수익률 아래 &quot;입금·출금 기록&quot;에 넣으면 계좌 손익과 손실 한도 계산에서 저절로 빠집니다. 손익이 말이 안 되면 &quot;손익 처음부터&quot;(지금을 0으로)를 누르세요.</Info>
              {st?.perf?.base && <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                <button disabled={!!busy} title="계좌 손익이 말이 안 되는 숫자일 때: 지금 평가액을 손익 0으로" onClick={() => { if (confirm("지금 계좌 평가액을 새 기준(손익 0)으로 잡고 예전 계좌 손익 기록을 지울까요?")) act("reset", () => post("/api/auto", { acct, action: "rebase", reset: true }), "지금 계좌 평가액을 손익 0으로 다시 잡았습니다."); }}>손익 처음부터</button>
              </span>}
            </h2>
            {!st?.perf?.summary ? <p className="help">아직 기록이 없습니다.</p> : (
              <div style={{ display: "grid", gap: 10 }}>
                <div className="kpis">
                  <div className="kpi"><div className="k">실제 계좌 손익</div><div className="v">{st.perf.summary.pnl != null ? signed(st.perf.summary.pnl) : "기록 없음"}</div><div className="s">{st.perf.summary.pnlPct != null ? `시작 평가액 대비 ${pct(st.perf.summary.pnlPct)}` : "계좌를 읽지 못했습니다"}</div></div>
                  <div className="kpi"><div className="k">기록</div><div className="v">{st.perf.summary.days}일</div><div className="s">{st.perf.env === "real" ? "실전" : "모의투자"}</div></div>
                </div>
                <PerfChart points={st.perf.points} base={st.perf.base?.total || 1} />
                <details>
                  <summary style={{ cursor: "pointer", fontSize: 13 }}>날짜별 기록</summary>
                  <div className="tablewrap" style={{ marginTop: 6 }}><table>
                    <thead><tr><th>날짜</th><th>계좌 총평가액</th><th>계좌 손익</th></tr></thead>
                    <tbody>{st.perf.points.slice(-20).reverse().map((p) => (
                      <tr key={p.date}><td>{p.date}</td><td>{p.total != null ? won(p.total) : "못 읽음"}</td><td>{p.pnl != null ? signed(p.pnl) : ""}</td></tr>
                    ))}</tbody>
                  </table></div>
                </details>
                <p className="help">기준: {st.perf.base ? `${st.perf.base.date} ${won(st.perf.base.total)}` : "아직 없음"}</p>
              </div>
            )}
          </div>
          <div className="card">
            <h2>실전 전환</h2>
            {!st ? <p className="help">확인 중…</p> : (
              <>
                <p className="help" style={{ marginTop: 0 }}>여기서 확인하기 전에는 실전 계좌로 자동 주문하지 않습니다. 다른 전략으로 바꾸거나 계좌·앱키를 바꾸면 다시 확인합니다.</p>
                <ul style={{ fontSize: 13, paddingLeft: 18, margin: "0 0 10px", lineHeight: 1.8 }}>
                  <li>{st.account === "real" ? "✓" : "○"} 주문 계좌: {st.account === "real" ? "실전" : <>모의투자 (<a href="/settings">설정</a>에서 이 계좌를 실전 계좌로)</>}</li>
                  <li>{st.account === "real" && !st.real.lock ? "✓" : "○"} 실전 주문 잠금: {st.account !== "real" ? "주문 계좌를 실전으로 바꾸면 확인합니다" : st.real.lock ?? "풀려 있음"}</li>
                  <li>{st.real.mockDays >= 5 ? "✓" : "○"} 모의투자로 자동 주문이 체결된 날: {st.real.mockDays}일 (5일 이상 권장)</li>
                  <li>{st.real.telegram ? "✓" : "○"} 텔레그램 알림: {st.real.telegram ? "연결됨" : "연결 안 됨 (권장)"}</li>
                  <li>{st.limit.realBudget > 0 && st.limit.maxLoss > 0 ? "✓" : "○"} 한도: 실전 운용 금액 상한 {st.limit.realBudget ? won(st.limit.realBudget) : "없음"}, 손실 한도 {st.limit.maxLoss ? `-${st.limit.maxLoss}%` : "없음"}</li>
                </ul>
                {st.real.confirmedAt ? (
                  <div className="btns">
                    <span style={{ fontSize: 13 }}>확인됨 ({new Date(st.real.confirmedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" })}){st.account === "real" ? " · 실전 계좌로 자동 주문합니다" : ""}</span>
                    <button disabled={!!busy} onClick={() => act("real", () => post("/api/auto", { acct, action: "real", on: false }), "실전 전환 확인을 취소했습니다. 실전 계좌로는 자동 주문하지 않습니다.")}>확인 취소</button>
                  </div>
                ) : (
                  <div className="row">
                    <label className="f">로그인 비밀번호<input type="password" autoComplete="current-password" value={realPw} onChange={(e) => setRealPw(e.target.value)} /></label>
                    <label className="f">&nbsp;<button disabled={!!busy || !realPw || !st.plan || st.account !== "real" || !!st.real.lock} onClick={() => act("real", () => post("/api/auto", { acct, action: "real", on: true, password: realPw }), "실전 전환을 확인했습니다. 다음 거래일 아침부터 실전 계좌로 자동 주문합니다.").then(() => setRealPw(""))}>실전 자동 매매 확인</button></label>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="card">
            <h2>장중 실시간 매도<Info>{(st?.markets?.length ?? 0) > 1 ? "한국 평일 09:00~15:20, 미국 뉴욕 09:35~15:50" : st?.market === "US" ? "뉴욕 09:35~15:50" : "평일 09:00~15:20"} 동안 매도 가격에 닿으면 바로 팝니다.</Info></h2>
            {!st?.intradayDays?.length ? <p className="help">아직 장중 감시 기록이 없습니다.</p> : st.intradayDays.slice(0, 6).map((d) => (
              <details key={d.date + (d.market ?? "")} open={d.date === st.today} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }}>
                <summary style={{ cursor: "pointer", fontSize: 13 }}><b>{d.date}</b>{d.market === "US" ? " 미국" : ""} · {d.env === "real" ? "실전" : "모의"} · {d.done ? (d.reason ?? "끝남") : `감시 중 (가격 ${d.levels.length}개, 매도 ${d.sells.length}건)`}</summary>
                {d.levels.length > 0 && (
                  <div className="tablewrap" style={{ marginTop: 6 }}><table>
                    <thead><tr><th>종목</th><th>매도 가격</th><th>수량</th><th>마지막 현재가</th><th>규칙</th></tr></thead>
                    <tbody>{d.levels.map((l, i) => (
                      <tr key={i}><td>{l.name}</td><td>{money(d.market, l.usd ?? l.price)} {l.kind === "take_profit" ? "이상" : "이하"}</td><td>{l.qty ? `${l.qty}주` : "전부"}</td>
                        <td>{d.last?.[l.ticker] ? `${money(d.market, d.last[l.ticker].price)} (${d.last[l.ticker].at})` : ""}</td><td>{l.label}</td></tr>
                    ))}</tbody>
                  </table></div>
                )}
                {d.sells.length > 0 && (
                  <div className="tablewrap" style={{ marginTop: 6 }}><table>
                    <thead><tr><th>시각</th><th>종목</th><th>닿은 가격</th><th>수량</th><th>상태</th><th>체결</th></tr></thead>
                    <tbody>{d.sells.map((s, i) => (
                      <tr key={i}><td>{s.at}</td><td>{s.name} <span className="help">{s.ticker}</span><div className="help">{s.label}</div></td><td>{money(d.market, s.level)} (현재가 {money(d.market, s.seen)})</td><td>{s.qty}주</td>
                        <td>{ST[s.status]}{s.error ? <div className="help">{s.error}</div> : null}</td><td>{s.filledQty > 0 ? `${s.filledQty}주 · ${money(d.market, s.avgPrice)}` : ""}</td></tr>
                    ))}</tbody>
                  </table></div>
                )}
                {d.log.length > 0 && <ul className="help" style={{ margin: "6px 0 0", paddingLeft: 18, overflowWrap: "anywhere" }}>{d.log.slice(-8).map((l, i) => <li key={i}>{l.replace(/ \(주문번호 [^)]*\)/, "")}</li>)}</ul>}
              </details>
            ))}
          </div>
          <Ledger id={acct} onChanged={() => setRetKey((k) => k + 1)} />
          <TelegramCard tg={tg} busy={busy} act={act} post={post} />

          {st?.calendar && (
            <HolidayCard cal={st.calendar} markets={st.markets?.length ? st.markets : ["KR"]} owner={!!st.owner} busy={!!busy}
              onSave={(v) => act("holidays", () => post("/api/auto", { acct, action: "holidays", ...v }), "휴장일 설정을 저장했습니다.")}
              onRefresh={() => act("holidaysRefresh", () => post("/api/auto", { acct, action: "holidaysRefresh" }), "한국 휴장일을 새로 받았습니다.")} />
          )}
          {st?.owner && (
            <div className="card">
              <h2>실행 시각 (관리자)<Info>저녁 계산은 16:00 이후로 정하세요. 아침 주문은 09:00 전에 내면 시가에 체결되어 백테스트와 같습니다.</Info></h2>
              <div className="row">
                <label className="f">저녁 계산<input value={time} placeholder="18:00" onChange={(e) => setTime(e.target.value)} /></label>
                <button style={{ alignSelf: "end" }} disabled={!!busy} onClick={() => act("time", () => post("/api/auto", { acct, action: "time", eveningTime: time }), "계산 시각을 바꿨습니다.")}>저장</button>
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <label className="f">아침 주문<input value={mt.morning} placeholder="08:40" onChange={(e) => setMt({ ...mt, morning: e.target.value })} /></label>
                <label className="f">미체결 취소<input value={mt.cutoff} placeholder="10:00" onChange={(e) => setMt({ ...mt, cutoff: e.target.value })} /></label>
              </div>
              <button style={{ marginTop: 8 }} disabled={!!busy} onClick={() => act("times", () => post("/api/auto", { acct, action: "times", morningTime: mt.morning, cutoffTime: mt.cutoff }), "아침 시각을 바꿨습니다.")}>저장</button>
            </div>
          )}
        </section>
      </main>
    </>
  );
}
