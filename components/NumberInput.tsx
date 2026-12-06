"use client";

import { useEffect, useState, type InputHTMLAttributes, type ReactElement } from "react";

type Base = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">;

export const stripZeros = (s: string) => s.replace(/^(-?)0+(?=\d)/, "$1");

/**
 * 숫자 입력칸. 지워도 0으로 바뀌지 않고, 0 뒤에 숫자를 쳐도 앞의 0이 남지 않음.
 * 숫자 값이면 비운 채로 칸을 떠날 때 이전 값으로 돌아감(empty를 주면 그 값이 됨).
 */
type StrProps = Base & { value: string; onChange: (v: string) => void };
type NumProps = Base & { value: number; onChange: (v: number) => void; empty?: number };

/** 지워도 0이 되지 않고 앞의 0이 남지 않는 숫자 칸. 숫자 값은 비운 채 떠나면 이전 값(empty를 주면 그 값) */
export default function NumberInput(props: StrProps): ReactElement;
export default function NumberInput(props: NumProps): ReactElement;
export default function NumberInput(props: StrProps | NumProps) {
  if (typeof props.value === "string") {
    const { value, onChange, ...rest } = props as StrProps;
    return <input type="number" {...rest} value={value} onChange={(e) => onChange(stripZeros(e.target.value))} />;
  }
  return <NumericInput {...(props as NumProps)} />;
}

function NumericInput({ value, onChange, empty, onBlur, ...rest }: NumProps) {
  const show = (v: number) => (empty !== undefined && v === empty ? "" : String(v));
  const [text, setText] = useState(() => show(value));
  useEffect(() => {
    setText((t) => (t !== "" && Number(t) === value) || (t === "" && empty === value) ? t : show(value));
  }, [value, empty]);
  return (
    <input type="number" {...rest} value={text}
      onChange={(e) => {
        const t = stripZeros(e.target.value);
        setText(t);
        if (t === "") { if (empty !== undefined) onChange(empty); return; }
        const n = Number(t);
        if (Number.isFinite(n)) onChange(n);
      }}
      onBlur={(e) => { if (text === "" || !Number.isFinite(Number(text))) setText(show(value)); onBlur?.(e); }} />
  );
}
