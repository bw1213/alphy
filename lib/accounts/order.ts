import fs from "fs";
import { OWNER_ID, userFile, writeUserFile } from "../settings/userdir";

type Env = Record<string, string | undefined>;

const MAX = 100;

export function loadOrder(user: string = OWNER_ID, e: Env = process.env): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(userFile("account-order.json", user, e), "utf8"));
    return Array.isArray(j?.order) ? j.order.filter((x: unknown) => typeof x === "string").slice(0, MAX) : [];
  } catch { return []; }
}

export function saveOrder(ids: unknown, user: string = OWNER_ID, e: Env = process.env): string[] {
  if (!Array.isArray(ids)) throw new Error("순서 목록이 아닙니다");
  const order = [...new Set(ids.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(x)))].slice(0, MAX);
  writeUserFile("account-order.json", JSON.stringify({ order }), user, e);
  return order;
}
