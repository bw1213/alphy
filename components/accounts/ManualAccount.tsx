"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Login, { fetchAuth, type AuthState } from "@/components/Login";
import { StockSearch } from "@/components/StockSearch";
import type { SavedStrategy } from "@/lib/strategies/library";
import type { EveningReport, AutoOrder } from "@/lib/auto/evening";
import type { ManualPosition, ManualTrade, FeeRates } from "@/lib/manual/store";
import type { PriceBook } from "@/lib/manual/value";
import { fetchJob } from "@/lib/client/fetchData";
import Info from "@/components/Info";
import { HoldingsCard, LogCard, StrategyFields, TelegramCard, won, type TgState } from "@/components/accounts/AccountParts";
import AppNav from "@/components/AppNav";
import AccountList from "@/components/AccountList";
import AccountReturn from "@/components/accounts/AccountReturn";
import Ledger from "@/components/accounts/Ledger";
import NumberInput from "@/components/NumberInput";

interface PlanView { label: string; kind: string; strategyName: string | null; builtin: string | null; tickers: string[]; startDate: string; enabled: boolean; updatedAt: string }
interface AccountView { id: string; name: string; broker: string; cash: number; others?: "sell" | "keep"; positions: ManualPosition[]; plan: PlanView | null; log: EveningReport[]; updatedAt: string }
interface ManualState { accounts: AccountView[]; prices: PriceBook | null; trades: ManualTrade[]; brokers: string[]; rates: FeeRates; today: string }

const post = (body: unknown) => fetchJob("/api/manual", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

interface PosRow { ticker: string; name: string; qty: string; avgPrice: string }
interface Form {
  id: string; name: string; broker: string; cash: string; positions: PosRow[];
  strategy: string; tickers: string; startDate: string; enabled: boolean; others: "sell" | "keep";
}
const emptyForm = (today: string): Form => ({ id: "", name: "", broker: "토스증권", cash: "0", positions: [], strategy: "", tickers: "", startDate: today, enabled: true, others: "sell" });

const formOf = (a: AccountView, today: string): Form => ({
  id: a.id, name: a.name, broker: a.broker, cash: String(a.cash),
  positions: a.positions.map((p) => ({ ticker: p.ticker, name: p.name ?? "", qty: String(p.qty), avgPrice: String(Math.round(p.avgPrice * 100) / 100) })),
  strategy: a.plan ? (a.plan.builtin ? `builtin:${a.plan.builtin}` : `saved:${a.plan.strategyName}`) : "",
  tickers: a.plan?.tickers.join(", ") ?? "", startDate: a.plan?.startDate ?? today, enabled: a.plan?.enabled ?? true, others: a.others ?? "sell",
});

interface TradeForm { /** 고치는 기록 id (새 기록이면 없음) */ id?: string; ticker: string; name: string; side: "buy" | "sell"; qty: string; price: string; fee: string; date: string }

export default function ManualAccount({ onSwitch }: { onSwitch?: (id: string) => void }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [st, setSt] = useState<ManualState | null>(null);
  const [lib, setLib] = useState<SavedStrategy[]>([]);
  const [sel, setSel] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [trade, setTrade] = useState<TradeForm | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [tg, setTg] = useState<TgState | null>(null);
  const [delAsk, setDelAsk] = useState(false);
  /** 지우기를 한 번 누른 체결 기록 id (한 번 더 누르면 지움) */
  const [tradeDel, setTradeDel] = useState("");
  const [brokerText, setBrokerText] = useState<string | null>(null);
  const priceTried = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    const [m, l, t] = await Promise.all([
      fetch("/api/manual", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/strategies", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
      fetch("/api/telegram", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    ]);
    if (t) setTg(t);
    if (m) {
      const want = new URLSearchParams(window.location.search).get("id") ?? "";
      setSt(m);
      setSel((s) => (m.accounts.some((a: AccountView) => a.id === s) ? s : m.accounts.some((a: AccountView) => a.id === want) ? want : m.accounts[0]?.id ?? ""));
      setReloadKey((k) => k + 1);
    }
    if (Array.isArray(l)) setLib(l);
    return m as ManualState | null;
  }, []);

  /** 종가 받기 (대시보드와 같은 기록): 수익률을 보려면 보유 종목의 시세가 필요 */
  const refreshPrices = useCallback(async () => {
    await fetchJob("/api/dashboard", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "refresh" }) }, undefined, undefined, 720, 2000, "시세 받기");
  }, []);

  useEffect(() => {
    fetchAuth().then(async (a) => {
      setAuth(a);
      if (!a.loggedIn) return;
      const m = await load();
      if (m && new URLSearchParams(window.location.search).has("add")) {
        setForm(emptyForm(m.today)); setDelAsk(false); setBrokerText(null);
        try { window.history.replaceState(null, "", "/accounts"); } catch { /* 주소만 못 바꿈 */ }
      }
      // 시세가 없는 보유 종목이 있으면 한 번 알아서 받아 옴 (수익률·수익금액 표시용)
      const missing = m?.accounts.some((x) => x.positions.some((p) => !m.prices?.map[p.ticker]));
      if (missing && !priceTried.current) {
        priceTried.current = true;
        setBusy("prices");
        try { await refreshPrices(); await load(); } catch { /* 버튼으로 다시 */ } finally { setBusy(""); }
      }
    }).catch(() => setError("로그인 상태를 읽지 못했습니다"));
  }, [load, refreshPrices]);

  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(name); setError(""); setMsg("");
    try { await fn(); if (done) setMsg(done); await load(); return true; }
    catch (e) { setError((e as Error).message); return false; } finally { setBusy(""); }
  };

  const acc = st?.accounts.find((a) => a.id === sel) ?? null;
  const price = (t: string) => st?.prices?.map[t]?.close;
  const value = acc ? acc.cash + acc.positions.reduce((s, p) => s + p.qty * (price(p.ticker) ?? p.avgPrice), 0) : 0;
  const trades = useMemo(() => (st?.trades ?? []).filter((t) => t.accountId === sel), [st, sel]);
  const last = acc?.log.find((r) => r.status === "ok") ?? acc?.log[0];
  // 그 안내 뒤에 같은 종목·방향으로 기록한 체결이 있으면 "기록함"
  const recorded = (o: AutoOrder) => !!last && trades.some((t) => t.ticker === o.ticker && t.side === o.side && t.at > last.ranAt);

  const saveForm = () => form && act("save", async () => {
    const r: any = await post({
      action: "save",
      account: {
        id: form.id || undefined, name: form.name, broker: form.broker, cash: form.cash, others: form.others,
        positions: form.positions.filter((p) => p.ticker.trim()).map((p) => ({ ticker: p.ticker, name: p.name, qty: p.qty, avgPrice: p.avgPrice })),
        plan: form.strategy ? { strategy: form.strategy, tickers: form.tickers, startDate: form.startDate, enabled: form.enabled } : null,
      },
    });
    if (r?.id) setSel(r.id);
    setForm(null);
  }, "계좌를 저장했습니다.");

  const editTrade = (t: ManualTrade) => { setTradeDel(""); setTrade({ id: t.id, ticker: t.ticker, name: t.name ?? "", side: t.side, qty: String(t.qty), price: String(t.price), fee: String(t.fee), date: t.date }); };
  const startTrade = (o?: AutoOrder) => setTrade(o
    ? { ticker: o.ticker, name: o.name, side: o.side, qty: String(o.qty), price: String(Math.round(o.price)), fee: "", date: st?.today ?? "" }
    : { ticker: "", name: "", side: "buy", qty: "", price: "", fee: "", date: st?.today ?? "" });

  if (auth && !auth.loggedIn) return <main className="app"><Login auth={auth} title="로그인" onDone={() => fetchAuth().then((a) => { setAuth(a); load(); })} /></main>;

  const setPos = (i: number, patch: Partial<PosRow>) => form && setForm({ ...form, positions: form.positions.map((p, k) => (k === i ? { ...p, ...patch } : p)) });

  return (
    <>
      <AppNav title="계좌" sub="평일 저녁 계산 · 텔레그램 알림" />
      <main className="app">
        <section className="stack">
          <AccountList current={sel} reload={reloadKey} onPick={(id) => {
            if (!st?.accounts.some((a) => a.id === id)) return onSwitch ? onSwitch(id) : void (window.location.href = `/accounts?id=${id}`);
            setSel(id); setForm(null); setTrade(null); setTradeDel("");
            try { window.history.replaceState(null, "", `/accounts?id=${id}`); } catch { /* 주소만 못 바꿈 */ }
          }}
            onAdd={st ? () => { setForm(emptyForm(st.today)); setDelAsk(false); setBrokerText(null); } : undefined} />
          {sel && <AccountReturn id={sel} reload={reloadKey} onChange={load} />}

          {form && (
            <div className="card">
              <h2>{form.id ? "계좌 고치기" : "새 계좌"}</h2>
              <div className="row">
                <label className="f">계좌 이름<input value={form.name} placeholder="예: 토스 미국 주식" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                <label className="f"><span>증권사<Info>직접 넣은 증권사는 저장하면 목록에 남아 다음에도 고를 수 있습니다.</Info></span>
                  {brokerText == null ? (
                    <select value={st?.brokers.includes(form.broker) ? form.broker : "기타"} onChange={(e) => (e.target.value === "__custom" ? setBrokerText("") : setForm({ ...form, broker: e.target.value }))}>
                      {st?.brokers.map((b) => <option key={b}>{b}</option>)}
                      <option value="__custom">직접 입력…</option>
                    </select>
                  ) : (
                    <span style={{ display: "flex", gap: 6 }}>
                      <input autoFocus value={brokerText} placeholder="증권사 이름" maxLength={30} onChange={(e) => { setBrokerText(e.target.value); setForm({ ...form, broker: e.target.value.trim() || "기타" }); }} />
                      <button type="button" style={{ flex: "none" }} onClick={() => { setBrokerText(null); setForm({ ...form, broker: st?.brokers.includes(form.broker) ? form.broker : "기타" }); }}>목록</button>
                    </span>
                  )}
                </label>
              </div>
              {brokerText == null && st && form.broker && !["토스증권", "미래에셋증권", "한화투자증권", "키움증권", "삼성증권", "NH투자증권", "KB증권", "한국투자증권", "기타"].includes(form.broker) && (
                <p className="help">직접 넣은 증권사입니다. <button className="link" type="button" onClick={() => act("forget", () => post({ action: "forgetBroker", name: form.broker }), `"${form.broker}"을(를) 목록에서 지웠습니다 (이 이름을 쓰는 계좌는 그대로).`)}>목록에서 지우기</button></p>
              )}
              <label className="f" style={{ marginTop: 10 }}>예수금(원)<NumberInput min={0} value={form.cash} onChange={(v) => setForm({ ...form, cash: v })} /></label>
              <h3>보유 종목<Info>미국 종목 평균단가는 원화로 넣으세요.</Info></h3>
              {form.positions.length > 0 && (
                <div className="tablewrap"><table>
                  <thead><tr><th>종목</th><th>수량</th><th>평균단가(원)</th><th></th></tr></thead>
                  <tbody>{form.positions.map((p, i) => (
                    <tr key={i}>
                      <td>{p.name || p.ticker} <span className="help">{p.ticker}</span></td>
                      <td><NumberInput min={0} style={{ width: 80 }} value={p.qty} onChange={(v) => setPos(i, { qty: v })} /></td>
                      <td><NumberInput min={0} style={{ width: 110 }} value={p.avgPrice} onChange={(v) => setPos(i, { avgPrice: v })} /></td>
                      <td><button onClick={() => setForm({ ...form, positions: form.positions.filter((_, k) => k !== i) })}>빼기</button></td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
              <div style={{ marginTop: 6 }}>
                <StockSearch placeholder="보유 종목 이름으로 찾아 추가" exclude={form.positions.map((p) => p.ticker)} onPick={(s) => setForm((f) => f && ({ ...f, positions: [...f.positions, { ticker: s.code, name: s.name, qty: "", avgPrice: "" }] }))} />
              </div>

              <h3>전략</h3>
              <StrategyFields form={form} setForm={(f) => setForm((cur) => cur && (typeof f === "function" ? f(cur) : f))} lib={lib} today={st?.today} allowNone
                current={st?.accounts.find((a) => a.id === form.id)?.plan?.strategyName} extraTickers={form.positions.map((p) => p.ticker)}>
                <label className="f" style={{ marginTop: 10 }}><span>전략에 없는 보유 종목<Info>사고팔 수량은 이 계좌의 지금 평가액에 전략 비중을 곱해 정하고, 매수는 예수금과 매도 대금 안에서만 안내합니다.</Info></span>
                  <select value={form.others} onChange={(e) => setForm({ ...form, others: e.target.value as "sell" | "keep" })}>
                    <option value="sell">팔아서 전략 종목 사는 데 쓰기 (계좌 전체를 전략으로)</option>
                    <option value="keep">그대로 두기 (나머지 금액만 전략으로)</option>
                  </select>
                </label>
              </StrategyFields>
              <div className="btns" style={{ marginTop: 12 }}>
                <button className="primary" disabled={!!busy || !form.name.trim()} onClick={saveForm}>{busy === "save" ? "저장 중…" : "저장"}</button>
                <button disabled={!!busy} onClick={() => setForm(null)}>닫기</button>
                {form.id && (!delAsk ? <button disabled={!!busy} onClick={() => setDelAsk(true)}>계좌 지우기</button> : (
                  <button className="primary" disabled={!!busy} onClick={() => act("del", () => post({ action: "delete", id: form.id }), "계좌를 지웠습니다.").then(() => { setForm(null); setDelAsk(false); })}>정말 지우기 (기록도 사라짐)</button>
                ))}
              </div>
            </div>
          )}
          {error && <div className="error">{error}</div>}
          {msg && <p className="help" style={{ color: "var(--good)" }}>{msg}</p>}
        </section>

        <section className="stack">
          {!acc ? (
            <div className="card"><p className="help">계좌를 고르거나 추가하세요.</p></div>
          ) : (
            <>
              <HoldingsCard name={acc.name} sub={`${acc.broker} · 직접 주문`}
                rows={acc.positions.map((p) => ({ ticker: p.ticker, name: p.name ?? "", qty: p.qty, avgPrice: p.avgPrice, price: price(p.ticker) ?? null }))}
                cash={acc.cash} total={value} at={st?.prices ? `시세 ${st.prices.at.slice(0, 10)} 종가 · 잔고는 체결 기록으로` : "아직 시세 없음: 평가액은 평균단가로 계산"}
                plan={acc.plan} busy={!!busy} refreshing={busy === "prices"} editLabel="계좌·전략 고치기"
                onRefresh={() => act("prices", refreshPrices)} onEdit={() => { setForm(formOf(acc, st!.today)); setDelAsk(false); setBrokerText(null); }} />
              <LogCard title="저녁 계산 결과" mode="manual" log={acc.log} busy={!!busy} canRun={!!acc.plan} running={busy === "run"} tgLinked={!!tg?.linked}
                info={<>증권사 앱에서 주문한 뒤 &quot;체결 기록&quot;으로 넣으세요.</>}
                onRun={(notify) => act("run", () => post({ action: "run", accountId: acc.id, notify }))}
                onRecord={startTrade} done={(r, o) => r === last && recorded(o)} />

              <div className="card">
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>체결 기록
                  <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                    <button disabled={!!busy} style={{ fontWeight: 400 }} onClick={() => startTrade()}>+ 직접 기록</button>
                    {trades.length > 0 && <button disabled={!!busy} style={{ fontWeight: 400 }} onClick={() => act("undo", () => post({ action: "undo", accountId: acc.id }), "마지막 체결 기록을 되돌렸습니다.")}>마지막 기록 되돌리기</button>}
                  </span>
                </h2>
                {trade && (
                  <div style={{ display: "grid", gap: 8, marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
                    {trade.id && <p style={{ margin: 0, fontSize: 13 }}><b>체결 기록 고치기</b></p>}
                    {!trade.ticker ? <StockSearch placeholder="체결한 종목 찾기" onPick={(s) => setTrade({ ...trade, ticker: s.code, name: s.name })} /> : (
                      <p style={{ margin: 0, fontSize: 13 }}><b>{trade.name || trade.ticker}</b> <span className="help">{trade.ticker}</span> <button style={{ marginLeft: 6 }} onClick={() => setTrade({ ...trade, ticker: "", name: "" })}>바꾸기</button></p>
                    )}
                    <div className="row3">
                      <label className="f">구분<select value={trade.side} onChange={(e) => setTrade({ ...trade, side: e.target.value as "buy" | "sell" })}><option value="buy">매수</option><option value="sell">매도</option></select></label>
                      <label className="f">체결 수량<NumberInput min={1} value={trade.qty} onChange={(v) => setTrade({ ...trade, qty: v })} /></label>
                      <label className="f"><span>체결 가격(원)<Info>실제 체결 가격(미국은 원화)으로 넣으세요. 수수료는 비우면 어림합니다.</Info></span><NumberInput min={0} value={trade.price} onChange={(v) => setTrade({ ...trade, price: v })} /></label>
                    </div>
                    <div className="row">
                      <label className="f">수수료·세금(원, 비우면 어림)<NumberInput min={0} value={trade.fee} onChange={(v) => setTrade({ ...trade, fee: v })} /></label>
                      <label className="f">체결일<input type="date" value={trade.date} max={st?.today} onChange={(e) => setTrade({ ...trade, date: e.target.value })} /></label>
                    </div>
                    <div className="btns">
                      <button className="primary" disabled={!!busy || !trade.ticker || !trade.qty || !trade.price}
                        onClick={() => act("trade", () => post({ action: trade.id ? "editTrade" : "trade", accountId: acc.id, ...trade }), trade.id ? "체결 기록을 고치고 잔고를 다시 계산했습니다." : "체결을 기록하고 계좌 잔고를 바꿨습니다.").then((ok) => { if (ok) setTrade(null); })}>{busy === "trade" ? "저장 중…" : trade.id ? "고친 내용 저장" : "기록"}</button>
                      <button onClick={() => setTrade(null)}>닫기</button>
                    </div>
                  </div>
                )}
                {!trades.length ? <p className="help">아직 체결 기록이 없습니다.</p> : (
                  <div className="tablewrap"><table>
                    <thead><tr><th>체결일</th><th>구분</th><th>종목</th><th>수량</th><th>가격</th><th>금액</th><th>수수료·세금</th><th></th></tr></thead>
                    <tbody>{trades.slice(0, 50).map((t) => (
                      <tr key={t.id}><td>{t.date}</td><td style={{ color: t.side === "buy" ? "var(--bad)" : "var(--accent)" }}>{t.side === "buy" ? "매수" : "매도"}</td><td>{t.name ?? t.ticker} <span className="help">{t.ticker}</span></td><td>{t.qty.toLocaleString("ko-KR")}주</td><td>{won(t.price)}</td><td>{won(t.qty * t.price)}</td><td>{won(t.fee)}</td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <button disabled={!!busy} style={{ fontWeight: 400, padding: "2px 8px" }} onClick={() => editTrade(t)}>고치기</button>{" "}
                          {tradeDel !== t.id
                            ? <button disabled={!!busy} style={{ fontWeight: 400, padding: "2px 8px" }} onClick={() => setTradeDel(t.id)}>지우기</button>
                            : <button disabled={!!busy} style={{ padding: "2px 8px", background: "var(--bad)", borderColor: "var(--bad)", color: "#fff" }} onClick={() => act("tradeDel", () => post({ action: "deleteTrade", accountId: acc.id, id: t.id }), "체결 기록을 지우고 잔고를 다시 계산했습니다.").then(() => { setTradeDel(""); if (trade?.id === t.id) setTrade(null); })}>정말 지우기</button>}
                        </td></tr>
                    ))}</tbody>
                  </table></div>
                )}
              </div>
            </>
          )}
          {sel && <Ledger key={sel} id={sel} onChanged={load} />}
          <TelegramCard tg={tg} busy={busy} act={act} post={(url, body) => fetchJob(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })} />
        </section>
      </main>
    </>
  );
}
