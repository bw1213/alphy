// 예전 버전 기본 전략 코드로 저장한 내 전략을 지금 기본 전략으로 알아보게, git 기록에서 예전 코드의 해시를 모음
// 기본 전략 코드를 고친 뒤 커밋하고 실행: node scripts/legacy-codes.mjs
import { execFileSync } from "child_process";
import { writeFileSync } from "fs";
import { codeHash } from "../lib/strategies/codeHash.ts";

const FILE = "lib/strategies/index.ts";
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 });

function templates(src) {
  const out = {};
  const re = /(?:const|export const) (\w+) = `/g;
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex, body = "";
    for (; i < src.length; i++) {
      if (src[i] === "\\") { body += src[i] + src[i + 1]; i++; continue; }
      if (src[i] === "`") break;
      body += src[i];
    }
    try { out[m[1]] = new Function("return `" + body + "`")(); } catch { }
  }
  return out;
}

function idsByVar(src) {
  const out = {};
  for (const m of src.matchAll(/id: "([^"]+)",[\s\S]*?code: (\w+),/g)) out[m[2]] = out[m[2]] ?? m[1];
  return out;
}

const current = new Set();
const cur = templates(git("show", `HEAD:${FILE}`));
for (const c of Object.values(cur)) current.add(codeHash(c));
if (git("rev-parse", "--is-shallow-repository").trim() === "true") throw new Error("git 기록이 잘려 있어 예전 코드를 다 못 찾습니다: git fetch --unshallow");
const map = {};
for (const sha of git("log", "--format=%H", "--", FILE).trim().split("\n")) {
  const src = git("show", `${sha}:${FILE}`);
  const codes = templates(src), ids = idsByVar(src);
  for (const [v, code] of Object.entries(codes)) {
    const id = ids[v];
    const h = codeHash(code);
    if (id && !current.has(h)) map[h] = id;
  }
}
const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync("lib/strategies/legacyCodes.gen.ts", `export const LEGACY_CODES: Record<string, string> = ${JSON.stringify(sorted, null, 2)};\n`);
console.log(`${Object.keys(sorted).length}개`);
