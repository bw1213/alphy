"use client";

import Info from "@/components/Info";
import type { EveningReport } from "@/lib/auto/evening";
import { splitNotes } from "@/lib/auto/notes";

const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;

export function Scores({ r }: { r: EveningReport }) {
  const s = r.scores;
  if (!s?.rows.length) return null;
  const signed = (c: string) => !c.includes("변동성");
  return (
    <>
      <b style={{ fontSize: 13 }}>전략 계산 수치</b>
      <Info>오늘 종가로 전략이 계산한 값입니다. 모멘텀은 기간별 수익률의 평균, &quot;넘으려면&quot;은 모멘텀이 기준을 넘으려면 지금 가격에서 더 올라야 하는 정도, 변동성은 최근 60일 출렁임(연)입니다. 매매는 리밸런싱 날의 값으로 정합니다.</Info>
      <div className="tablewrap"><table>
        <thead><tr><th>종목</th>{s.cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{s.rows.map((x) => (
          <tr key={x.ticker}>
            <td>{x.name} <span className="help">{x.ticker}</span></td>
            {x.values.map((v, i) => (
              <td key={i} style={{ color: v == null || !signed(s.cols[i]) ? undefined : v > 0 ? "var(--bad)" : v < 0 ? "var(--accent)" : undefined }}>
                {v == null ? "–" : signed(s.cols[i]) ? pct(v) : `${v.toFixed(1)}%`}
              </td>
            ))}
          </tr>
        ))}</tbody>
      </table></div>
    </>
  );
}

export function Notes({ r }: { r: EveningReport }) {
  const { warnings, notes } = splitNotes(r);
  return (
    <>
      {warnings.map((w, i) => <p key={i} className="help">※ {w}</p>)}
      {notes.length > 0 && (
        <details><summary className="help" style={{ cursor: "pointer" }}>계산 참고 {notes.length}건</summary>
          {notes.map((w, i) => <p key={i} className="help" style={{ margin: "2px 0 0" }}>※ {w}</p>)}
        </details>
      )}
    </>
  );
}
