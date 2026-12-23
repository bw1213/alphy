import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOrder, saveOrder } from "@/lib/accounts/order";
import { sortByOrder } from "@/lib/accounts/sortOrder";

let dir: string;
let env: Record<string, string | undefined>;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-order-")); env = { ALPHY_CONFIG_DIR: dir }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("계좌 순서", () => {
  it("저장한 순서대로, 새 계좌는 원래 순서로 뒤에", () => {
    const items = ["kis", "kis-a1b2c3", "m1", "m2"].map((id) => ({ id }));
    expect(sortByOrder(items, ["m2", "kis", "gone"]).map((a) => a.id)).toEqual(["m2", "kis", "kis-a1b2c3", "m1"]);
    expect(sortByOrder(items, []).map((a) => a.id)).toEqual(["kis", "kis-a1b2c3", "m1", "m2"]);
  });
  it("저장·읽기, 이상한 값은 뺌", () => {
    expect(loadOrder("owner", env)).toEqual([]);
    saveOrder(["m2", "m2", "kis", 3, "../x"], "owner", env);
    expect(loadOrder("owner", env)).toEqual(["m2", "kis"]);
    expect(() => saveOrder("x", "owner", env)).toThrow();
  });
});
