"use client";

import { useCallback, useEffect, useState } from "react";
import Login, { fetchAuth, type AuthState } from "@/components/Login";
import { StockChips, StockSearch, splitCodes, useNameOf } from "@/components/StockSearch";
import { STRATEGIES } from "@/lib/strategies";
import type { SavedStrategy } from "@/lib/strategies/library";
import { universeLabel, universeTickers } from "@/lib/strategies/universe";
import type { EveningReport } from "@/lib/auto/evening";
import type { MorningDay } from "@/lib/auto/morning";
import type { IntradayDay } from "@/lib/auto/intraday";
import { fetchJob } from "@/lib/client/fetchData";
import type { PerfPoint, PerfSummary } from "@/lib/auto/perf";
import type { KisView } from "@/lib/manual/value";
import type { DayOrder } from "@/lib/kis/orders";
import type { DayInfo } from "@/lib/market/holidays";
import Info from "@/components/Info";
import { Notes, Scores } from "@/components/accounts/ReportParts";
import AppNav from "@/components/AppNav";
import AccountList from "@/components/AccountList";
import AccountReturn from "@/components/accounts/AccountReturn";
import Ledger from "@/components/accounts/Ledger";
import { marketOf, planMarkets } from "@/lib/auto/session";
import NumberInput from "@/components/NumberInput";

interface PlanView {
  label: string; kind: "builtin" | "cycle" | "builder" | "custom"; strategyName: string | null; builtin: string | null;
  tickers: string[]; budget: number; startDate: string; enabled: boolean; intraday?: boolean; flows?: boolean; updatedAt: string;
}
interface AutoState {
  acct?: string; acctName?: string; broker?: string;
  plan: PlanView | null; log: EveningReport[]; eveningTime: string; owner: boolean; today: string;
  lastEvening: { date: string; attempts: number; done: boolean } | null;
  lastMix?: { date: string; attempts: number; done: boolean } | null;
  limit: { realBudget: number; maxLoss: number }; account: "real" | "mock";
  times: { morning: string; cutoff: string }; days: MorningDay[]; intradayDays?: IntradayDay[]; market?: "KR" | "US"; markets?: ("KR" | "US")[]; mixTime?: string;
  perf: { base: { date: string; total: number } | null; budget: number; env: "real" | "mock"; points: PerfPoint[]; summary: PerfSummary | null } | null;
  real: { confirmedAt: string | null; lock: string | null; mockDays: number; telegram: boolean };
  accountView?: KisView | null;
  calendar?: CalendarView;
}
const ST = { waiting: "대기", placed: "주문됨", partial: "일부 체결", filled: "체결", cancelled: "취소", failed: "실패", skipped: "건너뜀" } as const;
interface TgState { botSet: boolean; bot: string | null; owner: boolean; linked: boolean; chatName: string | null; code: string | null }

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

async function post(url: string, body: unknown) {
  return fetchJob(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

const money = (m: "KR" | "US" | undefined, n: number) => (m === "US" ? `$${n.toFixed(2)}` : won(n));
const signed = (n: number) => `${n >= 0 ? "+" : "-"}${won(Math.abs(n))}`;
const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

function PerfChart({ points, budget }: { points: PerfPoint[]; budget: number }) {
  if (points.length < 2) return null;
  const W = 640, H = 180, L = 44, R = 8, T = 8, B = 20;
  const a = points.map((p) => (p.pnl == null ? null : (p.pnl / budget) * 100));
  const s = points.map((p) => ((p.strategy - budget) / budget) * 100);
  const all = [...s, ...a.filter((x): x is number => x != null), 0];
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
  const x = (i: number) => L + (i / (points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (vals: (number | null)[]) => vals.map((v, i) => (v == null ? "" : `${i === 0 || vals[i - 1] == null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto" }} role="img" aria-label="계좌 손익과 전략 손익 추이">
        {[lo, 0, hi].map((v, i) => (
          <g key={i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--grid, #ddd)" strokeDasharray={v === 0 ? "" : "3 3"} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity="0.6">{v.toFixed(1)}%</text></g>
        ))}
        <text x={L} y={H - 4} fontSize="11" fill="currentColor" opacity="0.6">{points[0].date}</text>
        <text x={W - R} y={H - 4} textAnchor="end" fontSize="11" fill="currentColor" opacity="0.6">{points.at(-1)!.date}</text>
        <path d={line(s)} fill="none" stroke="var(--series-2, #d95926)" strokeWidth="2" />
        <path d={line(a)} fill="none" stroke="var(--series-1, #2a78d6)" strokeWidth="2" />
      </svg>
      <div className="help" style={{ display: "flex", gap: 14 }}>
        <span><span style={{ display: "inline-block", width: 14, height: 2, background: "var(--series-1, #2a78d6)", verticalAlign: "middle", marginRight: 4 }} />실제 계좌</span>
        <span><span style={{ display: "inline-block", width: 14, height: 2, background: "var(--series-2, #d95926)", verticalAlign: "middle", marginRight: 4 }} />전략 계산(백테스트)</span>
      </div>
    </div>
  );
}

const kstTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function AccountCard({ v, busy, onRefresh }: { v: KisView | null; busy: boolean; onRefresh: () => void }) {
  const stock = v ? v.positions.reduce((a, p) => a + p.value, 0) : 0;
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>지금 계좌{v ? ` (${v.env === "real" ? "실전" : "모의투자"})` : ""}
        <Info>증권사 잔고를 그대로 보여 줍니다 (국내·미국 주식, 원화·달러 예수금을 원화로). 저녁 계산 결과의 &quot;전략 기준 평가액&quot;은 리밸런싱 날마다 이 계좌에 다시 맞추고 그 사이엔 전략대로 움직인 값이라, 리밸런싱 사이에는 이 숫자와 조금 다를 수 있습니다.</Info>
        <span style={{ marginLeft: "auto" }}><button disabled={busy} onClick={onRefresh}>{busy ? "읽는 중…" : "계좌 새로 읽기"}</button></span>
      </h2>
      {!v ? <p className="help">아직 계좌를 읽지 않았습니다. &quot;계좌 새로 읽기&quot;를 누르세요.</p> : (
        <div style={{ display: "grid", gap: 10 }}>
          <div className="kpis">
            <div className="kpi"><div className="k">계좌 평가액</div><div className="v">{won(v.total)}</div><div className="s">{kstTime(v.at)} 기준</div></div>
            <div className="kpi"><div className="k">예수금</div><div className="v">{won(v.cash)}</div><div className="s">원화·달러 합침</div></div>
            <div className="kpi"><div className="k">주식</div><div className="v">{won(stock)}</div><div className="s">{v.positions.length}종목</div></div>
          </div>
          {v.positions.length > 0 && (
            <div className="tablewrap"><table>
              <thead><tr><th>종목</th><th>수량</th><th>평균단가</th><th>현재가</th><th>평가액</th><th>손익</th></tr></thead>
              <tbody>{v.positions.map((p) => {
                const pnl = p.value - p.qty * p.avgPrice;
                return <tr key={p.ticker}><td>{p.name || p.ticker} <span className="help">{p.ticker}</span></td><td>{p.qty.toLocaleString("ko-KR")}주</td><td>{won(p.avgPrice)}</td><td>{won(p.price)}</td><td>{won(p.value)}</td>
                  <td style={{ color: pnl >= 0 ? "var(--bad)" : "var(--accent)" }}>{signed(pnl)}</td></tr>;
              })}</tbody>
            </table></div>
          )}
          {v.note && <p className="help">※ {v.note}</p>}
        </div>
      )}
    </div>
  );
}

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

function Report({ r }: { r: EveningReport }) {
  if (r.status === "error") return <div className="error">계산하지 못했습니다: {r.error}</div>;
  if (r.status === "holiday") return <p className="help">{r.warnings[0] ?? "휴장일로 보고 건너뛰었습니다."}</p>;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="kpis">
        {r.accountTotal != null && <div className="kpi"><div className="k">계좌 평가액 (계산 때)</div><div className="v">{won(r.accountTotal)}</div><div className="s">예수금 {won(r.accountCash ?? 0)} · 주식 {won(r.accountStock ?? 0)}</div></div>}
        <div className="kpi"><div className="k">전략 기준 평가액 <Info>목표 수량을 계산하는 기준입니다. 리밸런싱하는 날마다 실제 계좌의 전략 몫(계좌 평가액에서 운용 전부터 있던 돈과 전략 밖 종목을 뺀 값)으로 다시 맞추고, 그 사이에는 전략 수익률과 입출금만큼 움직입니다. 그래서 체결가·수수료·건너뛴 주문으로 생긴 차이가 다음 리밸런싱 뒤로 넘어가지 않습니다.</Info></div><div className="v">{won(r.base ?? r.flowAdj?.base ?? r.equity ?? 0)}</div><div className="s">{r.sync ? "오늘 실제 계좌에 맞춤" : r.syncedAt ? `${r.syncedAt.date} 계좌에 맞춘 뒤 전략대로` : "운용 금액에서 출발"}{r.flowAdj && r.flowAdj.net ? ` · 입출금 ${r.flowAdj.net >= 0 ? "+" : "-"}${won(Math.abs(r.flowAdj.net))}` : ""} · 시세 {r.dataDate}</div></div>
        <div className="kpi"><div className="k">{(r.markets?.length ?? 0) > 1 ? "다음 주문" : "내일 주문"}</div><div className="v">{r.orders.length}건</div><div className="s">{r.kept ? "목표 보유와 같음 (보유 유지)" : "목표 보유에 맞추려고 사고팔 종목"}</div></div>
      </div>
      {r.orders.length > 0 && (
        <div className="tablewrap"><table>
          <thead><tr><th>구분</th><th>종목</th><th>수량</th><th>지금 → 목표</th><th>금액(오늘 종가)</th><th>이유</th></tr></thead>
          <tbody>{r.orders.map((o) => (
            <tr key={o.ticker + o.side}>
              <td style={{ color: o.side === "buy" ? "var(--bad)" : "var(--accent)" }}>{o.side === "buy" ? "매수" : "매도"}</td>
              <td>{o.name} <span className="help">{o.ticker}</span>{(r.markets?.length ?? 0) > 1 ? <span className="help"> · {marketOf(o.ticker) === "US" ? "미국 장" : "한국 장"}</span> : null}</td>
              <td>{o.qty.toLocaleString("ko-KR")}주</td><td>{o.curQty} → {o.targetQty}</td><td>{won(o.amount)}</td><td>{o.note ?? ""}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {r.targets && r.targets.length > 0 && (
        <>
          <b style={{ fontSize: 13 }}>전략상 목표 보유</b>
          <Info>목표 수량 = 전략 기준 평가액 × 전략 비중 ÷ 오늘 종가. 매일 실제 보유와 비교해 차이가 평가액의 2% 이상이면 차이만큼 사고팝니다(전부 팔기·새로 사기는 작아도 함). 백테스트와 같은 기준입니다. 전략에 없는 종목은 건드리지 않습니다.</Info>
          <div className="tablewrap"><table>
            <thead><tr><th>종목</th><th>지금</th><th>목표</th><th>차이</th><th>목표 비중</th><th>오늘 종가</th></tr></thead>
            <tbody>{r.targets.map((t) => {
              const d = t.targetQty - t.curQty;
              return (
                <tr key={t.ticker}>
                  <td>{t.name} <span className="help">{t.ticker}</span></td>
                  <td>{t.curQty.toLocaleString("ko-KR")}주</td><td><b>{t.targetQty.toLocaleString("ko-KR")}주</b></td>
                  <td style={{ color: d > 0 ? "var(--bad)" : d < 0 ? "var(--accent)" : undefined }}>{d > 0 ? `+${d}` : d}주</td>
                  <td>{(t.weight * 100).toFixed(1)}%</td><td>{won(t.price)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </>
      )}
      <Scores r={r} />
      {r.sellLevels.length > 0 && (
        <>
          <b style={{ fontSize: 13 }}>장중 매도 기준 가격</b>
          <Info>{r.intraday
            ? "장중에 이 가격에 닿으면 바로 시장가로 팝니다."
            : "알림용 가격입니다. 종가로 확인해 다음 날 아침에 팝니다."} {(r.markets?.length ?? 0) > 1 ? "주문은 종목마다 다음 한국 장 또는 미국 장에 냅니다." : "주문 목록은 다음 거래일 아침에 냅니다."}</Info>
          <div className="tablewrap"><table>
            <thead><tr><th>종목</th><th>기준 가격</th>{r.intraday && <th>매도 수량</th>}<th>오늘 종가</th><th>차이</th><th>규칙</th></tr></thead>
            <tbody>{r.sellLevels.map((s, i) => (
              <tr key={i}><td>{s.name} <span className="help">{s.ticker}</span></td><td>{won(s.price)}{s.usd ? ` ($${s.usd.toFixed(2)})` : ""} {s.kind === "take_profit" ? "이상" : "이하"}</td>{r.intraday && <td>{s.qty ? `${s.qty.toLocaleString("ko-KR")}주` : "전부"}</td>}<td>{won(s.close)}</td><td>{s.gap >= 0 ? "+" : ""}{s.gap.toFixed(1)}%</td><td>{s.label}</td></tr>
            ))}</tbody>
          </table></div>
        </>
      )}
      <p className="help">보유 수량 기준: {r.holdingsFrom === "account" ? `실제 계좌 (${r.account === "real" ? "실전" : "모의투자"})` : "전략상 보유 (계좌를 읽지 못함)"}</p>
      <Notes r={r} />
    </div>
  );
}

export default function AutoAccount({ acct = "kis", onSwitch }: { acct?: string; onSwitch?: (id: string) => void }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [st, setSt] = useState<AutoState | null>(null);
  const [tg, setTg] = useState<TgState | null>(null);
  const [lib, setLib] = useState<SavedStrategy[]>([]);
  const [form, setForm] = useState({ strategy: "", tickers: "", budget: "1000000", startDate: "", enabled: true, intraday: true, flows: true });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [token, setToken] = useState("");
  const [time, setTime] = useState("");
  const [mt, setMt] = useState({ morning: "", cutoff: "" });
  const [stopAsk, setStopAsk] = useState(false);
  const [realPw, setRealPw] = useState("");
  const [sendTg, setSendTg] = useState(false);
  const [open, setOpen] = useState(0);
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
      if (p) setForm({ strategy: p.builtin ? `builtin:${p.builtin}` : `saved:${p.strategyName}`, tickers: p.tickers.join(", "), budget: String(p.budget), startDate: p.startDate, enabled: p.enabled, intraday: p.intraday !== false, flows: p.flows !== false });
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
  const nameOf = useNameOf(picked?.universe?.mode === "list" ? splitCodes(picked.universe.tickers) : []);
  const isCycle = !!picked?.cycle;

  if (auth && !auth.loggedIn) return <main className="app"><Login auth={auth} title="로그인" onDone={() => fetchAuth().then((a) => { setAuth(a); load(); })} /></main>;

  return (
    <>
      <AppNav title="계좌" sub={<>평일 {st?.eveningTime ?? "18:00"} 계산 · 텔레그램 알림</>} />
      <main className="app">
        <section className="stack">
          <AccountList current={acct} onPick={onSwitch} />
          <AccountReturn id={acct} reload={retKey} />
          <div className="card">
            <h2>운용 전략{st?.acctName && st.acct !== "kis" ? ` · ${st.acctName}` : ""}</h2>
            <label className="f">전략
              <select value={form.strategy} onChange={(e) => { const v = e.target.value; const s = lib.find((x) => `saved:${x.name}` === v); const own = universeTickers(s?.universe); setForm({ ...form, strategy: v, ...(own ? { tickers: own } : {}), ...(typeof s?.intraday === "boolean" ? { intraday: s.intraday } : {}) }); }}>
                <option value="">고르세요</option>
                {lib.length > 0 && <optgroup label="내 전략 보관함">{lib.map((s) => <option key={s.name} value={`saved:${s.name}`}>{s.name}{s.cycle ? " (적립·분할 매도)" : s.builder ? " (조건 고르기)" : " (코드)"}</option>)}</optgroup>}
                <optgroup label="기본 전략">{STRATEGIES.map((s) => <option key={s.id} value={`builtin:${s.id}`}>{s.name}</option>)}</optgroup>
              </select>
            </label>
            {picked?.universe ? (
              <p className="help" style={{ marginTop: 10 }}>대상 종목: <b>{universeLabel(picked.universe, nameOf)}</b><Info>종목은 내 전략에 저장된 것을 씁니다. 백테스트 화면에서 바꿔 저장하면 여기도 따라 바뀝니다.</Info></p>
            ) : (<>
            <label className="f" style={{ marginTop: 10 }}>대상 종목 {isCycle ? "(필수)" : "(비우면 전략 기본: 시총 상위 종목)"}
              <input value={form.tickers} placeholder="예: 069500, 005930" onChange={(e) => setForm({ ...form, tickers: e.target.value })} />
            </label>
            <StockChips value={form.tickers} onChange={(v) => setForm((f) => ({ ...f, tickers: v }))} />
            <div style={{ marginTop: 6 }}>
              <StockSearch placeholder="종목 이름으로 찾아 추가" onPick={(s) => setForm((f) => ({ ...f, tickers: [...new Set([...f.tickers.split(/[\s,]+/).filter(Boolean), s.code])].join(", ") }))} />
            </div>
            </>)}
            {planMarkets({ tickers: picked?.universe?.mode === "list" ? splitCodes(picked.universe.tickers) : splitCodes(form.tickers) }).length > 1 && (
              <p className="help" style={{ marginTop: 10 }}>한국·미국 섞은 운용<Info>미국 장이 끝난 뒤 한국 시간 아침 {st?.mixTime ?? "07:00"}에 계산하고, 한국 종목은 한국 장에, 미국 종목은 그날 밤 미국 장에 주문합니다. {st?.broker === "toss" ? "토스증권은 자동 환전이 없어 미국 주식을 사려면 달러 예수금이 있어야 합니다 (모자라면 그 매수는 다음 장으로 미뤄짐)." : "한국 주식을 판 돈으로 미국 주식을 바로 사려면 한국투자증권 통합증거금 신청이 필요합니다 (안 하면 그 매수는 다음 장으로 미뤄짐)."}</Info></p>
            )}
            <div className="row" style={{ marginTop: 10 }}>
              <label className="f">운용 금액(원)<NumberInput min={100000} step={100000} value={form.budget} onChange={(v) => setForm({ ...form, budget: v })} /></label>
              <label className="f">운용 시작일<input type="date" value={form.startDate} max={st?.today} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
            </div>
            
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 8 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> 매일 저녁 자동 계산·알림 켜기
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={typeof picked?.intraday === "boolean" ? picked.intraday : form.intraday} disabled={typeof picked?.intraday === "boolean"} onChange={(e) => setForm({ ...form, intraday: e.target.checked })} /> 장중 실시간 매도 (손절·익절·하락 매도 가격에 장중에 닿으면 바로 팖){typeof picked?.intraday === "boolean" && " · 내 전략 설정"}
              <Info>끄면 종가 확인 후 다음 날 아침에 팝니다.</Info>
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
              <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.flows} onChange={(e) => setForm({ ...form, flows: e.target.checked })} /> 입출금을 전략에 반영
              <Info>운용 시작일 뒤 이 계좌에 기록된 입금·출금(누적 수익률 카드의 입출금)만큼 전략 평가액을 늘리고 줄여 목표 수량을 계산합니다. 입금하면 다음 계산에서 전략 비중대로 사고, 출금하면 그만큼 팝니다. 끄면 운용 금액에서 출발한 전략 평가액만 씁니다.</Info>
            </label>
            <div className="btns" style={{ marginTop: 12 }}>
              <button className="primary" disabled={!!busy || !form.strategy} onClick={() => act("save", () => post("/api/auto", { acct, action: "save", ...form, budget: Number(form.budget) }), "저장했습니다. 보관함에서 전략을 고쳐도 여기서 다시 저장해야 운용에 반영됩니다.")}>{busy === "save" ? "저장 중…" : "저장"}</button>
              {st?.plan && <button disabled={!!busy} onClick={() => act("del", () => post("/api/auto", { acct, action: "delete" }), "운용 전략을 지웠습니다.")}>운용 그만두기</button>}
            </div>
            {st && <p className="help">주문 계좌: {st.account === "real" ? "실전" : "모의투자"} · 손실 한도 {st.limit.maxLoss ? `-${st.limit.maxLoss}%` : "없음"}{st.account === "real" ? ` · 실전 운용 금액 상한 ${st.limit.realBudget ? won(st.limit.realBudget) : "없음"}` : ""} (<a href="/settings">설정</a>)</p>}
            {st?.plan && <p className="help">지금 운용: <b>{st.plan.label}</b> · {won(st.plan.budget)} · {st.plan.startDate}부터 · {st.plan.enabled ? "켜짐" : "꺼짐"} · 장중 매도 {st.plan.intraday !== false ? "켜짐" : "꺼짐"}</p>}
          </div>

          <div className="card">
            <h2>텔레그램 알림</h2>
            {!tg ? <p className="help">확인 중…</p> : (
              <>
                {tg.owner && (
                  <div style={{ marginBottom: 12 }}>
                    <p className="help" style={{ marginTop: 0 }}>관리자 봇: {tg.botSet ? <span className="badge ok">@{tg.bot} 연결됨</span> : <span className="badge no">봇 없음</span>}<Info>@BotFather 에서 /newbot 으로 받은 토큰을 넣으세요.</Info></p>
                    
                    <div className="row">
                      <input type="password" placeholder={tg.botSet ? "새 토큰으로 바꾸기 (비우고 저장하면 해제)" : "봇 토큰 (123456:ABC…)"} value={token} onChange={(e) => setToken(e.target.value)} />
                      <button disabled={!!busy} onClick={() => act("token", () => post("/api/telegram", { action: "token", token }), token ? "봇을 연결했습니다." : "봇 연결을 해제했습니다.").then(() => setToken(""))}>{busy === "token" ? "확인 중…" : "봇 저장"}</button>
                    </div>
                  </div>
                )}
                {!tg.botSet ? <p className="help">관리자가 봇을 연결해야 합니다.</p> : tg.linked ? (
                  <>
                    <p style={{ fontSize: 13, margin: 0 }}>내 알림: <span className="badge ok">연결됨</span> {tg.chatName}</p>
                    <div className="btns" style={{ marginTop: 8 }}>
                      <button disabled={!!busy} onClick={() => act("test", () => post("/api/telegram", { action: "test" }), "시험 알림을 보냈습니다.")}>시험 알림</button>
                      <button disabled={!!busy} onClick={() => act("unlink", () => post("/api/telegram", { action: "unlink" }), "연결을 끊었습니다.")}>연결 끊기</button>
                    </div>
                  </>
                ) : (
                  <>
                    <ol style={{ fontSize: 13, paddingLeft: 18, margin: 0, lineHeight: 1.8 }}>
                      <li><button disabled={!!busy} onClick={() => act("code", () => post("/api/telegram", { action: "code" }))}>연결 코드 만들기</button></li>
                      {tg.code && <li>텔레그램에서 <a href={`https://t.me/${tg.bot}?start=${tg.code}`} target="_blank" rel="noreferrer">@{tg.bot}</a> 을 열고 <b>시작(Start)</b>을 누르거나 <code>{tg.code}</code> 를 보내세요.</li>}
                      {tg.code && <li><button disabled={!!busy} onClick={() => act("verify", () => post("/api/telegram", { action: "verify" }), "텔레그램을 연결했습니다.")}>{busy === "verify" ? "확인 중…" : "보냈어요, 확인"}</button></li>}
                    </ol>
                    <p className="help">코드는 30분 동안 쓸 수 있습니다.</p>
                  </>
                )}
              </>
            )}
          </div>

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
          {error && <div className="error">{error}</div>}
          {msg && <p className="help" style={{ color: "var(--good)" }}>{msg}</p>}
        </section>

        <section className="stack">
          {st?.plan && <OrdersCard st={st} />}
          {st?.accountView !== undefined && <AccountCard v={st.accountView} busy={busy === "account"} onRefresh={() => act("account", () => post("/api/dashboard", { action: "refresh" }))} />}
          <div className="card">
            <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>{(st?.markets?.length ?? 0) > 1 ? "계산 결과" : "저녁 계산 결과"}
              {(st?.markets?.length ?? 0) > 1 && <Info>섞은 운용은 한국 시간 아침 {st?.mixTime ?? "07:00"}에 계산합니다.</Info>}
              <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", fontSize: 12, fontWeight: 400 }}>
                {tg?.linked && <label style={{ display: "flex", gap: 4, alignItems: "center" }}><input type="checkbox" style={{ width: "auto", flex: "none" }} checked={sendTg} onChange={(e) => setSendTg(e.target.checked)} />텔레그램으로도</label>}
                <button disabled={!!busy || !st?.plan} onClick={() => act("run", () => post("/api/auto", { acct, action: "run", notify: sendTg })).then(() => setOpen(0))}>{busy === "run" ? "계산 중…" : "지금 계산해 보기"}</button>
                <button disabled={!!busy || !st?.plan} title="지금 운용 전략을 저장하기 전의 저녁 계산 기록과 끝난 아침 주문·장중 감시 기록을 지웁니다 (진행 중인 주문은 남김)" onClick={() => { if (confirm("지금 운용 전략을 저장하기 전의 기록과 끝난 주문·감시 기록을 지울까요? 되돌릴 수 없습니다.")) act("clear", () => post("/api/auto", { acct, action: "clear" }), "지난 기록을 지웠습니다."); }}>{busy === "clear" ? "지우는 중…" : "지난 기록 지우기"}</button>
              </span>
            </h2>
            {(st?.markets?.length ?? 0) > 1
              ? st?.lastMix && <p className="help" style={{ marginTop: 0 }}>마지막 자동 계산: {st.lastMix.date} ({st.lastMix.done ? "완료" : `시도 ${st.lastMix.attempts}번`})</p>
              : st?.lastEvening && <p className="help" style={{ marginTop: 0 }}>마지막 자동 계산: {st.lastEvening.date} ({st.lastEvening.done ? "완료" : `시도 ${st.lastEvening.attempts}번`})</p>}
            {!st?.log.length ? <p className="help">아직 계산 기록이 없습니다.</p> : (
              <div style={{ display: "grid", gap: 8 }}>
                {st.log.map((r, i) => (
                  <div key={r.runDate + r.trigger + i} style={{ borderTop: i ? "1px solid var(--border)" : "none", paddingTop: i ? 8 : 0 }}>
                    <button style={{ width: "100%", textAlign: "left", display: "flex", gap: 8 }} onClick={() => setOpen(open === i ? -1 : i)}>
                      <b>{r.runDate}</b> {r.trigger === "manual" ? "직접" : "자동"} · {r.label} ·{" "}
                      {r.status === "ok" ? `주문 ${r.orders.length}건, 매도 기준 ${r.sellLevels.length}개` : r.status === "holiday" ? (r.noData ? "새 시세 없음" : "휴장") : "오류"}
                    </button>
                    {open === i && <div style={{ marginTop: 8 }}><Report r={r} /></div>}
                  </div>
                ))}
              </div>
            )}
          </div>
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
            {!st?.days.length ? <p className="help">아직 주문 기록이 없습니다.</p> : st.days.slice(0, 6).map((d) => (
              <details key={d.date + (d.market ?? "")} open={d.date === st.today} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }}>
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
                {d.log.length > 0 && <ul className="help" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{d.log.slice(-8).map((l, i) => <li key={i}>{l}</li>)}</ul>}
              </details>
            ))}
          </div>
          <div className="card">
            <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>성과: 실제 계좌와 전략 비교
              <Info>입금·출금은 <a href="/dashboard">전체 계좌</a> 화면 아래 &quot;입금·출금 기록&quot;에 넣으면 계좌 손익과 손실 한도 계산에서 저절로 빠집니다. 손익이 말이 안 되면 &quot;손익 처음부터&quot;(지금을 0으로)를 누르세요.</Info>
              {st?.perf?.base && <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                <button disabled={!!busy} title="계좌 손익이 말이 안 되는 숫자일 때: 지금 평가액을 손익 0으로" onClick={() => { if (confirm("지금 계좌 평가액을 새 기준(손익 0)으로 잡고 예전 계좌 손익 기록을 지울까요?")) act("reset", () => post("/api/auto", { acct, action: "rebase", reset: true }), "지금 계좌 평가액을 손익 0으로 다시 잡았습니다."); }}>손익 처음부터</button>
              </span>}
            </h2>
            {!st?.perf?.summary ? <p className="help">아직 기록이 없습니다.</p> : (
              <div style={{ display: "grid", gap: 10 }}>
                <div className="kpis">
                  <div className="kpi"><div className="k">실제 계좌 손익</div><div className="v">{st.perf.summary.pnl != null ? signed(st.perf.summary.pnl) : "기록 없음"}</div><div className="s">{st.perf.summary.pnlPct != null ? `운용 금액 대비 ${pct(st.perf.summary.pnlPct)}` : "계좌를 읽지 못했습니다"}</div></div>
                  <div className="kpi"><div className="k">전략 계산 손익</div><div className="v">{signed(st.perf.summary.strategyPnl)}</div><div className="s">운용 금액 대비 {pct(st.perf.summary.strategyPct)}</div></div>
                  <div className="kpi"><div className="k">차이 (계좌 − 전략)</div><div className="v">{st.perf.summary.gap != null ? `${st.perf.summary.gap >= 0 ? "+" : ""}${st.perf.summary.gap.toFixed(2)}%p` : "-"}</div><div className="s">{st.perf.summary.days}일 기록 · {st.perf.env === "real" ? "실전" : "모의투자"}</div></div>
                </div>
                <PerfChart points={st.perf.points} budget={st.perf.budget} />
                <details>
                  <summary style={{ cursor: "pointer", fontSize: 13 }}>날짜별 기록</summary>
                  <div className="tablewrap" style={{ marginTop: 6 }}><table>
                    <thead><tr><th>날짜</th><th>계좌 총평가액</th><th>계좌 손익</th><th>전략 평가액</th><th>전략 손익</th></tr></thead>
                    <tbody>{st.perf.points.slice(-20).reverse().map((p) => (
                      <tr key={p.date}><td>{p.date}</td><td>{p.total != null ? won(p.total) : "못 읽음"}</td><td>{p.pnl != null ? signed(p.pnl) : ""}</td><td>{won(p.strategy)}</td><td>{signed(p.strategy - st.perf!.budget)}</td></tr>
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
                <p className="help" style={{ marginTop: 0 }}>여기서 확인하기 전에는 실전 계좌로 자동 주문하지 않습니다. 전략·금액을 바꾸면 다시 확인합니다.</p>
                <ul style={{ fontSize: 13, paddingLeft: 18, margin: "0 0 10px", lineHeight: 1.8 }}>
                  <li>{st.account === "real" ? "✓" : "○"} 주문 계좌: {st.account === "real" ? "실전" : <>모의투자 (<a href="/settings">설정</a>에서 {acct === "kis" ? "주문 대상을 실전으로" : "이 계좌를 실전 계좌로"})</>}</li>
                  <li>{st.account === "real" && !st.real.lock ? "✓" : "○"} 실전 주문 잠금: {st.account !== "real" ? "주문 계좌를 실전으로 바꾸면 확인합니다" : st.real.lock ?? "풀려 있음"}</li>
                  <li>{st.real.mockDays >= 5 ? "✓" : "○"} 모의투자로 자동 주문이 체결된 날: {st.real.mockDays}일 (5일 이상 권장)</li>
                  <li>{st.real.telegram ? "✓" : "○"} 텔레그램 알림: {st.real.telegram ? "연결됨" : "연결 안 됨 (권장)"}</li>
                  <li>{st.limit.realBudget > 0 && st.limit.maxLoss > 0 ? "✓" : "○"} 한도: 실전 운용 금액 상한 {st.limit.realBudget ? won(st.limit.realBudget) : "없음"}, 손실 한도 {st.limit.maxLoss ? `-${st.limit.maxLoss}%` : "없음"}</li>
                </ul>
                {st.real.confirmedAt ? (
                  <div className="btns">
                    <span style={{ fontSize: 13 }}>확인됨 ({new Date(st.real.confirmedAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}){st.account === "real" ? " · 실전 계좌로 자동 주문합니다" : ""}</span>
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
                {d.log.length > 0 && <ul className="help" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{d.log.slice(-8).map((l, i) => <li key={i}>{l}</li>)}</ul>}
              </details>
            ))}
          </div>
          <Ledger id={acct} onChanged={() => setRetKey((k) => k + 1)} />
        </section>
      </main>
    </>
  );
}
