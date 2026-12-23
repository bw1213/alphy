"use client";

import { useState, type ReactNode } from "react";
import { StockChips, StockSearch, splitCodes, useNameOf } from "@/components/StockSearch";
import { STRATEGIES } from "@/lib/strategies";
import type { SavedStrategy } from "@/lib/strategies/library";
import { universeLabel, universeTickers } from "@/lib/strategies/universe";
import type { EveningReport, AutoOrder } from "@/lib/auto/evening";
import { marketOf } from "@/lib/auto/session";
import Info from "@/components/Info";
import { Notes, Scores } from "@/components/accounts/ReportParts";

export type Mode = "auto" | "manual";

export const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
export const signed = (n: number) => `${n >= 0 ? "+" : "-"}${won(Math.abs(n))}`;
export const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const tone = (n: number) => (n >= 0 ? "var(--bad)" : "var(--accent)");
const sideColor = (s: "buy" | "sell") => (s === "buy" ? "var(--bad)" : "var(--accent)");

export interface HoldingRow { ticker: string; name: string; qty: number; avgPrice: number; price: number | null }

/** 계좌 요약 카드: 평가액·손익·전략 + 보유 종목 표 */
export function HoldingsCard({ name, sub, rows, cash, total, at, plan, busy, refreshing, onRefresh, onEdit, editLabel, note }: {
  name: string; sub: string; rows: HoldingRow[] | null; cash: number; total: number; at: string;
  plan: { label: string; startDate: string; enabled: boolean } | null;
  busy: boolean; refreshing: boolean; onRefresh: () => void; onEdit: () => void; editLabel: string; note?: string;
}) {
  const known = (rows ?? []).filter((p) => p.price);
  const pnlSum = known.reduce((s, p) => s + (p.price! - p.avgPrice) * p.qty, 0);
  const costSum = known.reduce((s, p) => s + p.avgPrice * p.qty, 0);
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>{name} <span className="help" style={{ margin: 0 }}>{sub}</span>
        <button style={{ marginLeft: "auto", fontWeight: 400 }} disabled={busy} onClick={onEdit}>{editLabel}</button>
      </h2>
      {!rows ? <p className="help">아직 잔고를 읽지 않았습니다. &quot;잔고·시세 새로 받기&quot;를 누르세요.</p> : (
        <div className="kpis">
          <div className="kpi"><div className="k">평가액</div><div className="v">{won(total)}</div><div className="s">예수금 {won(cash)} 포함</div></div>
          <div className="kpi"><div className="k">보유 평가 손익</div>
            <div className="v" style={{ color: known.length ? tone(pnlSum) : undefined }}>{known.length ? signed(pnlSum) : "–"}</div>
            <div className="s">{known.length ? `수익률 ${pct(costSum > 0 ? (pnlSum / costSum) * 100 : 0)} · 매입 ${won(costSum)}` : rows.length ? "시세를 받으면 표시" : "보유 종목 없음"}</div></div>
          <div className="kpi"><div className="k">전략</div><div className="v" style={{ fontSize: 15 }}>{plan ? plan.label : "없음"}</div><div className="s">{plan ? `${plan.startDate}부터 · ${plan.enabled ? "켜짐" : "꺼짐"}` : `"${editLabel}"에서 전략을 정하세요`}</div></div>
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
        <button disabled={busy} onClick={onRefresh}>{refreshing ? "받는 중…" : "잔고·시세 새로 받기"}</button>
        <span className="help" style={{ margin: 0 }}>{at}</span>
      </div>
      {rows && rows.length > 0 && (
        <div className="tablewrap" style={{ marginTop: 10 }}><table>
          <thead><tr><th>종목</th><th>수량</th><th>평균단가</th><th>현재가</th><th>매입 금액</th><th>평가액</th><th>수익금액</th><th>수익률</th></tr></thead>
          <tbody>{rows.map((p) => {
            const pnl = p.price ? (p.price - p.avgPrice) * p.qty : null;
            return (
              <tr key={p.ticker}>
                <td>{p.name || p.ticker} <span className="help">{p.ticker}</span></td><td>{p.qty.toLocaleString("ko-KR")}주</td><td>{won(p.avgPrice)}</td>
                <td>{p.price ? won(p.price) : "–"}</td><td>{won(p.qty * p.avgPrice)}</td><td>{won(p.qty * (p.price ?? p.avgPrice))}</td>
                <td style={{ color: pnl == null ? undefined : tone(pnl) }}>{pnl == null ? "–" : signed(pnl)}</td>
                <td style={{ color: pnl == null ? undefined : tone(pnl) }}>{pnl == null || !(p.avgPrice > 0) ? "–" : pct((p.price! / p.avgPrice - 1) * 100)}</td>
              </tr>
            );
          })}</tbody>
          {known.length > 0 && (
            <tfoot><tr style={{ fontWeight: 600 }}>
              <td>합계</td><td></td><td></td><td></td><td>{won(costSum)}</td><td>{won(costSum + pnlSum)}</td>
              <td style={{ color: tone(pnlSum) }}>{signed(pnlSum)}</td><td style={{ color: tone(pnlSum) }}>{pct(costSum > 0 ? (pnlSum / costSum) * 100 : 0)}</td>
            </tr></tfoot>
          )}
        </table></div>
      )}
      {note && <p className="help">※ {note}</p>}
    </div>
  );
}

/** 저녁 계산 한 번의 결과 (수동 계좌는 주문마다 "체결 기록" 버튼) */
export function Report({ r, mode, onRecord, done }: { r: EveningReport; mode: Mode; onRecord?: (o: AutoOrder) => void; done?: (o: AutoOrder) => boolean }) {
  if (r.status === "error") return <div className="error">계산하지 못했습니다: {r.error}</div>;
  if (r.status === "holiday") return <p className="help">{r.warnings[0] ?? "휴장일로 보고 건너뛰었습니다."}</p>;
  const mixed = (r.markets?.length ?? 0) > 1;
  const buy = r.orders.filter((o) => o.side === "buy").reduce((s, o) => s + o.amount, 0);
  const sell = r.orders.filter((o) => o.side === "sell").reduce((s, o) => s + o.amount, 0);
  const short = mode === "manual" && buy > (r.accountCash ?? 0) + sell;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="kpis">
        {r.accountTotal != null && <div className="kpi"><div className="k">계좌 평가액 (계산 때)</div><div className="v">{won(r.accountTotal)}</div><div className="s">예수금 {won(r.accountCash ?? 0)}{r.accountStock != null ? ` · 주식 ${won(r.accountStock)}` : ""}</div></div>}
        {r.base != null && <div className="kpi"><div className="k">전략에 쓰는 금액 <Info>리밸런싱하는 날 실제 계좌 평가액에서 운용 전부터 있던 돈과 전략 밖 종목을 뺀 금액입니다. 이 금액 × 전략 비중 ÷ 종가로 목표 수량을 정합니다.</Info></div><div className="v">{won(r.base)}</div><div className="s">시세 {r.dataDate}</div></div>}
        <div className="kpi"><div className="k">다음 주문</div><div className="v">{r.orders.length}건</div><div className="s">{r.kept ? "목표 보유와 같음 (보유 유지)" : mode === "manual" ? "증권사 앱에서 직접 주문" : "알피가 자동으로 주문"}</div></div>
      </div>
      {r.orders.length > 0 && (
        <div className="tablewrap"><table>
          <thead><tr><th>구분</th><th>종목</th><th>수량</th><th>지금 → 목표</th><th>오늘 종가</th><th>금액</th><th>이유</th>{onRecord && <th></th>}</tr></thead>
          <tbody>{r.orders.map((o) => (
            <tr key={o.ticker + o.side}>
              <td style={{ color: sideColor(o.side), fontWeight: 600 }}>{o.side === "buy" ? "매수" : "매도"}</td>
              <td>{o.name} <span className="help">{o.ticker}</span>{mixed ? <span className="help"> · {marketOf(o.ticker) === "US" ? "미국 장" : "한국 장"}</span> : null}</td>
              <td><b>{o.qty.toLocaleString("ko-KR")}주</b></td><td>{o.curQty} → {o.targetQty}</td><td>{won(o.price)}</td><td>{won(o.amount)}</td><td>{o.note ?? ""}</td>
              {onRecord && <td>{done?.(o) ? <span className="badge ok">기록함</span> : <button onClick={() => onRecord(o)}>체결 기록</button>}</td>}
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {r.targets && r.targets.length > 0 && (
        <>
          <b style={{ fontSize: 13 }}>전략상 목표 보유</b>
          <Info>리밸런싱하는 날 목표 수량 = 전략에 쓰는 금액 × 전략 비중 ÷ 오늘 종가로 정하고, 실제 보유와 차이가 그 금액의 2% 이상이면 차이만큼 사고팝니다(전부 팔기·새로 사기는 작아도 함). 백테스트와 같은 기준입니다.</Info>
          <div className="tablewrap"><table>
            <thead><tr><th>종목</th><th>지금</th><th>목표</th><th>차이</th><th>목표 비중</th><th>오늘 종가</th></tr></thead>
            <tbody>{r.targets.map((t) => {
              const d = t.targetQty - t.curQty;
              return (
                <tr key={t.ticker}>
                  <td>{t.name} <span className="help">{t.ticker}</span>{t.outside ? <span className="help"> · 전략에 없는 종목</span> : null}</td>
                  <td>{t.curQty.toLocaleString("ko-KR")}주</td><td><b>{t.targetQty.toLocaleString("ko-KR")}주</b></td>
                  <td style={{ color: d > 0 ? "var(--bad)" : d < 0 ? "var(--accent)" : undefined }}>{d > 0 ? `+${d}` : d}주</td>
                  <td>{t.outside ? "–" : `${(t.weight * 100).toFixed(1)}%`}</td><td>{t.price > 0 ? won(t.price) : "–"}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </>
      )}
      <Scores r={r} />
      {short && <p className="help" style={{ color: "var(--bad)" }}>매수에 약 {won(buy)}이 필요한데 예수금과 매도 대금을 합쳐 약 {won((r.accountCash ?? 0) + sell)}입니다. 입금하거나 수량을 줄이세요.</p>}
      {r.sellLevels.length > 0 && (
        <>
          <b style={{ fontSize: 13 }}>{r.intraday ? "장중 매도 기준 가격" : "매도 기준 가격 (종가로 확인)"}</b>
          <Info>{r.intraday ? "장중에 이 가격에 닿으면 바로 시장가로 팝니다." : "종가로 확인해 다음 거래일에 팝니다."}</Info>
          <div className="tablewrap"><table>
            <thead><tr><th>종목</th><th>기준 가격</th>{r.intraday && <th>매도 수량</th>}<th>오늘 종가</th><th>차이</th><th>규칙</th></tr></thead>
            <tbody>{r.sellLevels.map((s, i) => (
              <tr key={i}><td>{s.name} <span className="help">{s.ticker}</span></td><td>{won(s.price)}{s.usd ? ` ($${s.usd.toFixed(2)})` : ""} {s.kind === "take_profit" ? "이상" : "이하"}</td>{r.intraday && <td>{s.qty ? `${s.qty.toLocaleString("ko-KR")}주` : "전부"}</td>}<td>{won(s.close)}</td><td>{s.gap >= 0 ? "+" : ""}{s.gap.toFixed(1)}%</td><td>{s.label}</td></tr>
            ))}</tbody>
          </table></div>
        </>
      )}
      <p className="help">보유 수량 기준: {mode === "manual" ? "기록한 잔고" : r.holdingsFrom === "account" ? `실제 계좌 (${r.account === "real" ? "실전" : "모의투자"})` : "계좌를 읽지 못함"}</p>
      <Notes r={r} />
    </div>
  );
}

/** 계산 결과 카드: 맨 위 기록만 펼치고 지난 기록은 접어 둠 */
export function LogCard({ title, info, log, mode, busy, canRun, running, onRun, tgLinked, lastAuto, extra, onRecord, done }: {
  title: string; info?: ReactNode; log: EveningReport[]; mode: Mode; busy: boolean; canRun: boolean; running: boolean;
  onRun: (notify: boolean) => Promise<unknown>; tgLinked: boolean; lastAuto?: ReactNode; extra?: ReactNode;
  onRecord?: (o: AutoOrder) => void; done?: (r: EveningReport, o: AutoOrder) => boolean;
}) {
  const [open, setOpen] = useState(0);
  const [sendTg, setSendTg] = useState(false);
  const row = (r: EveningReport, i: number) => (
    <div key={r.runDate + r.trigger + i} style={{ borderTop: i > 1 ? "1px solid var(--border)" : "none", paddingTop: i > 1 ? 8 : 0 }}>
      <button style={{ width: "100%", textAlign: "left", display: "flex", gap: 8 }} onClick={() => setOpen(open === i ? -1 : i)}>
        <b>{r.runDate}</b> {r.trigger === "manual" ? "직접" : "자동"} · {r.label} ·{" "}
        {r.status === "ok" ? `주문 ${r.orders.length}건${r.sellLevels.length ? `, 매도 기준 ${r.sellLevels.length}개` : ""}` : r.status === "holiday" ? (r.noData ? "새 시세 없음" : "휴장") : "오류"}
      </button>
      {open === i && <div style={{ marginTop: 8 }}><Report r={r} mode={mode} onRecord={onRecord} done={done ? (o) => done(r, o) : undefined} /></div>}
    </div>
  );
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>{title}
        {info && <Info>{info}</Info>}
        <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", fontSize: 12, fontWeight: 400 }}>
          {tgLinked && <label style={{ display: "flex", gap: 4, alignItems: "center" }}><input type="checkbox" style={{ width: "auto", flex: "none" }} checked={sendTg} onChange={(e) => setSendTg(e.target.checked)} />텔레그램으로도</label>}
          <button disabled={busy || !canRun} onClick={() => onRun(sendTg).then(() => setOpen(0))}>{running ? "계산 중…" : "지금 계산해 보기"}</button>
          {extra}
        </span>
      </h2>
      {lastAuto && <p className="help" style={{ marginTop: 0 }}>{lastAuto}</p>}
      {!canRun ? <p className="help">전략이 없습니다. 위 계좌 카드의 고치기에서 정하세요.</p> : !log.length ? <p className="help">아직 계산 기록이 없습니다.</p> : (
        <div style={{ display: "grid", gap: 8 }}>
          {row(log[0], 0)}
          {log.length > 1 && (
            <details style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
              <summary className="help" style={{ cursor: "pointer" }}>지난 계산 {log.length - 1}건</summary>
              <div style={{ display: "grid", gap: 8, marginTop: 8 }}>{log.slice(1).map((r, k) => row(r, k + 1))}</div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export interface PlanFields { strategy: string; tickers: string; startDate: string; enabled: boolean }

/** 전략 고르기·대상 종목·운용 시작일·켜기 (수동·자동 계좌 같은 칸) */
export function StrategyFields<F extends PlanFields>({ form, setForm, lib, today, current, allowNone, extraTickers, children }: {
  form: F; setForm: (f: F | ((f: F) => F)) => void; lib: SavedStrategy[]; today?: string; current?: string | null;
  allowNone?: boolean; extraTickers?: string[]; children?: ReactNode;
}) {
  const picked = form.strategy.startsWith("saved:") ? lib.find((s) => `saved:${s.name}` === form.strategy) : null;
  const nameOf = useNameOf(picked?.universe?.mode === "list" ? splitCodes(picked.universe.tickers) : []);
  const add = (codes: string[]) => setForm((f) => ({ ...f, tickers: [...new Set([...f.tickers.split(/[\s,]+/).filter(Boolean), ...codes])].join(", ") }));
  return (
    <>
      <label className="f">적용할 전략
        <select value={form.strategy} onChange={(e) => {
          const v = e.target.value;
          const s = lib.find((x) => `saved:${x.name}` === v);
          const own = universeTickers(s?.universe);
          setForm({ ...form, strategy: v, ...(own ? { tickers: own } : {}), ...(typeof s?.intraday === "boolean" && "intraday" in form ? { intraday: s.intraday } : {}) });
        }}>
          <option value="">{allowNone ? "없음 (계좌만 기록)" : "고르세요"}</option>
          {current && !lib.some((v) => v.name === current) && <option value={`saved:${current}`}>{current} (지금 쓰는 전략)</option>}
          {lib.length > 0 && <optgroup label="내 전략 보관함">{lib.map((s) => <option key={s.name} value={`saved:${s.name}`}>{s.name}{s.cycle ? " (적립·분할 매도)" : s.builder ? " (조건 고르기)" : " (코드)"}</option>)}</optgroup>}
          <optgroup label="기본 전략">{STRATEGIES.map((s) => <option key={s.id} value={`builtin:${s.id}`}>{s.name}</option>)}</optgroup>
        </select>
      </label>
      {form.strategy && (
        <>
          {picked?.universe ? (
            <p className="help" style={{ marginTop: 10 }}>대상 종목: <b>{universeLabel(picked.universe, nameOf)}</b><Info>종목은 내 전략에 저장된 것을 씁니다. 백테스트 화면에서 바꿔 저장하면 여기도 따라 바뀝니다.</Info></p>
          ) : (<>
            <label className="f" style={{ marginTop: 10 }}>대상 종목 {picked?.cycle ? "(필수)" : "(비우면 전략 기본: 시총 상위 종목)"}
              <input value={form.tickers} placeholder="예: 069500, QQQ" onChange={(e) => setForm({ ...form, tickers: e.target.value })} />
            </label>
            <StockChips value={form.tickers} onChange={(v) => setForm((f) => ({ ...f, tickers: v }))} />
            <div style={{ marginTop: 6 }}>
              <StockSearch placeholder="종목 이름으로 찾아 추가" onPick={(s) => add([s.code])} />
            </div>
            {extraTickers && extraTickers.length > 0 && <div className="btns" style={{ marginTop: 6 }}><button onClick={() => add(extraTickers)}>보유 종목 넣기</button></div>}
          </>)}
          <div className="row" style={{ marginTop: 10 }}>
            <label className="f">운용 시작일<input type="date" value={form.startDate} max={today} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
          </div>
          {children}
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 8 }}>
            <input type="checkbox" style={{ width: "auto", flex: "none" }} checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> 매일 저녁 계산·텔레그램 알림 켜기
          </label>
        </>
      )}
    </>
  );
}

export interface TgState { botSet: boolean; bot: string | null; owner: boolean; linked: boolean; chatName: string | null; code: string | null }

export function TelegramCard({ tg, busy, act, post }: {
  tg: TgState | null; busy: string; act: (name: string, fn: () => Promise<unknown>, done?: string) => Promise<unknown>;
  post: (url: string, body: unknown) => Promise<unknown>;
}) {
  const [token, setToken] = useState("");
  return (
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
  );
}
