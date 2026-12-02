#!/usr/bin/env node
/**
 * 一次性数据修复（长期保留）：把「只在 xiai 本地、CARD 缺失」的人物属性补写回 CARD。
 *
 * 背景：`xiai-admin-token` 的 `updatePerson` 只写本地 `xiai_persons`，而详情页优先读 CARD
 * ⇒ 后台「編輯印人資料」新增的属性永远不上屏。本脚本按本地有值 / CARD 缺键做差集，经
 * card-api 的 `updatePersonFields` 补写（不直写 `card_persons`）。
 *
 * 用法：
 *   node scripts/repair-admin-edit-card-sync.mjs                 # dry-run（默认，零写入）
 *   node scripts/repair-admin-edit-card-sync.mjs --apply         # 真写 + 逐字段回读断言
 *   node scripts/repair-admin-edit-card-sync.mjs --api-url <url> --key-file <path>
 *
 * 约定：
 *   - 字段面 = FIELD_SCOPE（11 个属性键）；**不写 `name_cht`**（CARD 用 family/given *_cht，不是全名）。
 *   - CARD 侧读 `exportPersons` / 写 `updatePersonFields` / 复核 `getPerson`，全程走 card-api。
 *   - 本地侧只读 `xiai_persons`（CloudBase node-sdk，只读，绝不写）。
 *   - 幂等：CARD 已有值的键不进差集 ⇒ 重跑 0 变更。
 *   - 密钥只从本机文件读，命令行不接收密钥、不打印密钥。
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 锚定本脚本所在仓的 node_modules（任意 cwd 下运行都能解析 @cloudbase/node-sdk）
const require = createRequire(fileURLToPath(import.meta.url));

const DEFAULT_API_URL =
  'https://liwu-cny1313-d1gb2fukyb7cb19bb-1463728495.ap-shanghai.app.tcloudbase.com/card-api';
const DEFAULT_KEY_FILE = path.join(homedir(), '.config', 'card', 'api.env');
const DEFAULT_SECRET_FILE = path.join(homedir(), '.config', 'tencent', 'cloudbase', 'xiai.env');
const ENV_ID = 'liwu-cny1313-d1gb2fukyb7cb19bb';
const SOURCE = 'xiai-admin-repair';
const TIMEOUT_MS = 60_000;

/** 待补字段面（与派单一致，逐字固定） */
const FIELD_SCOPE = [
  'biography',
  'birth_year',
  'death_year',
  'dynasty',
  'zhaihao',
  'zhaihao_alts',
  'courtesy_name',
  'art_name',
  'biehao_text',
  'native_place',
  'courtesy_alt_names',
];

function parseArgs(argv) {
  const out = { apply: false, apiUrl: process.env.CARD_API_URL || DEFAULT_API_URL, keyFile: DEFAULT_KEY_FILE, secretFile: DEFAULT_SECRET_FILE };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--api-url') out.apiUrl = argv[++i];
    else if (a === '--key-file') out.keyFile = argv[++i];
    else if (a === '--secret-file') out.secretFile = argv[++i];
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

function usage() {
  return [
    'usage: node scripts/repair-admin-edit-card-sync.mjs [--apply] [--api-url <url>] [--key-file <path>]',
    '',
    '  默认 dry-run（只打印差集，零写入）；--apply 才经 card-api updatePersonFields 写入并回读断言。',
    '  密钥取自 ~/.config/card/api.env（CARD_API_KEY，600），命令行不接受密钥。',
  ].join('\n');
}

/* ---------------- 凭据（只读文件、绝不打印） ---------------- */

async function loadCardKey(keyFile) {
  let text;
  try {
    text = await readFile(keyFile, 'utf8');
  } catch (err) {
    throw new Error(`读取密钥文件失败（${keyFile}）：${err.code || err.message}`);
  }
  const line = text.split('\n').find((l) => /^\s*(export\s+)?CARD_API_KEY\s*=/.test(l));
  if (!line) throw new Error(`密钥文件里没有 CARD_API_KEY（${keyFile}）`);
  const value = line.replace(/^\s*(export\s+)?CARD_API_KEY\s*=\s*/, '').trim().replace(/^["']|["']$/g, '');
  if (!value) throw new Error('CARD_API_KEY 为空');
  return value;
}

async function loadCloudSecrets(secretFile) {
  let text;
  try {
    text = await readFile(secretFile, 'utf8');
  } catch (err) {
    throw new Error(`读取 CloudBase 凭据失败（${secretFile}）：${err.code || err.message}`);
  }
  const kv = {};
  for (const raw of text.split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(raw.trim());
    if (m) kv[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  if (!kv.CLOUDBASE_SECRET_ID || !kv.CLOUDBASE_SECRET_KEY) {
    throw new Error(`凭据文件缺少 CLOUDBASE_SECRET_ID / CLOUDBASE_SECRET_KEY（${secretFile}）`);
  }
  return { secretId: kv.CLOUDBASE_SECRET_ID, secretKey: kv.CLOUDBASE_SECRET_KEY };
}

/* ---------------- 值判定 ---------------- */

/** 空值：undefined / null / 空串 / 纯空白 / 空数组 / 0（0 只是「不详」标记，不算有值） */
function isBlank(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'number') return v === 0;
  return false;
}

/** 与 card-api `sameValue` 同形：数组逐元素、对象按键序归一后比字符串 */
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }
  return v === undefined ? null : v;
}
function sameValue(a, b) {
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

/* ---------------- card-api 客户端 ---------------- */

async function cardCall(apiUrl, key, op, payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let body;
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op, key, payload }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!body || body.ok !== true) {
    throw new Error(`${op} 失败：${(body && (body.code || body.msg)) || 'unknown'}`);
  }
  return body;
}

/* ---------------- 数据读取 ---------------- */

async function readLocalPersons(secret) {
  const cloudbase = require('@cloudbase/node-sdk');
  const app = cloudbase.init({ env: ENV_ID, secretId: secret.secretId, secretKey: secret.secretKey });
  const db = app.database();
  const rows = [];
  let skip = 0;
  for (;;) {
    const res = await db.collection('xiai_persons').skip(skip).limit(1000).get();
    const batch = (res && res.data) || [];
    rows.push(...batch);
    if (batch.length < 1000) break;
    skip += batch.length;
    if (skip > 10000) throw new Error('xiai_persons 行数异常，停止');
  }
  return rows;
}

/* ---------------- 扫描差集 ---------------- */

function scan(localRows, cardRows) {
  const cardById = new Map();
  for (const row of cardRows) {
    const id = String(row.person_id || row._id || '');
    if (id) cardById.set(id, row);
  }

  const pending = []; // { person_id, card_id, local, fields: {k: v} }
  const noCardRow = [];
  for (const local of localRows) {
    const cardId = String(local.card_id || '');
    if (!/^\d{9}$/.test(cardId)) continue;
    const card = cardById.get(cardId);
    if (!card) {
      noCardRow.push({ person_id: local.id || local._id, card_id: cardId });
      continue;
    }
    const fields = {};
    for (const k of FIELD_SCOPE) {
      if (isBlank(local[k])) continue; // 本地没值 ⇒ 不是本单范围
      if (!isBlank(card[k])) continue; // CARD 已有值 ⇒ 不覆盖
      fields[k] = local[k];
    }
    if (Object.keys(fields).length > 0) {
      pending.push({ person_id: String(local.id || local._id), card_id: cardId, local, fields });
    }
  }

  // 行数差（只报不动）：CARD 侧未被 xiai 引用的行 ＋ xiai 侧无 card_id / CARD 查无此行的行
  const localCardIds = new Set(localRows.map((r) => String(r.card_id || '')).filter((x) => /^\d{9}$/.test(x)));
  const cardOnly = [...cardById.keys()].filter((id) => !localCardIds.has(id)).sort();
  const localOnly = localRows
    .filter((r) => {
      const cid = String(r.card_id || '');
      return !/^\d{9}$/.test(cid) || !cardById.has(cid);
    })
    .map((r) => ({ person_id: String(r.id || r._id), card_id: String(r.card_id || ''), name_cht: String(r.name_cht || '') }));

  return { pending, noCardRow, cardOnly, localOnly };
}

/* ---------------- 输出 ---------------- */

function show(v) {
  const s = Array.isArray(v) ? JSON.stringify(v) : String(v);
  return s;
}

function reportScan(result, counts) {
  console.log(`扫描完成：xiai_persons=${counts.local}  card_persons=${counts.card}  字段面=${FIELD_SCOPE.length} 键`);
  console.log('');
  if (result.pending.length === 0) {
    console.log('差集为空：本地有值而 CARD 缺失的字段 0 个（无需修复）。');
  } else {
    console.log(`待补写 ${result.pending.length} 人：`);
    for (const p of result.pending) {
      console.log(`  ${p.person_id}  card=${p.card_id}  updated_at=${p.local.updated_at || ''}`);
      for (const k of Object.keys(p.fields)) {
        console.log(`      + ${k} = ${show(p.fields[k])}`);
      }
    }
  }
  if (result.noCardRow.length > 0) {
    console.log('');
    console.log(`⚠ 本地 card_id 在 CARD 查无（跳过，不建人）：${result.noCardRow.length} 行`);
    for (const r of result.noCardRow) console.log(`    ${r.person_id} card=${r.card_id}`);
  }
  console.log('');
  console.log(`行数差（只报不动）：card_persons=${counts.card} − xiai_persons=${counts.local} = ${counts.card - counts.local}`);
  console.log(`  CARD 有、xiai 未引用：${result.cardOnly.length} 行${result.cardOnly.length ? ' → ' + result.cardOnly.join(', ') : ''}`);
  console.log(`  xiai 有、CARD 查无/无 card_id：${result.localOnly.length} 行${result.localOnly.length ? ' → ' + result.localOnly.map((r) => `${r.person_id}(card=${r.card_id || '∅'},${r.name_cht})`).join(', ') : ''}`);
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }

  const key = await loadCardKey(args.keyFile);
  const secret = await loadCloudSecrets(args.secretFile);

  const localRows = await readLocalPersons(secret);
  const exported = await cardCall(args.apiUrl, key, 'exportPersons', {});
  const cardRows = exported.rows || [];

  const result = scan(localRows, cardRows);
  reportScan(result, { local: localRows.length, card: cardRows.length });

  if (!args.apply) {
    console.log('');
    console.log('dry-run：未写入任何数据（加 --apply 才执行写入）。');
    return;
  }

  if (result.pending.length === 0) {
    console.log('');
    console.log('--apply：差集为空，0 变更（幂等）。');
    return;
  }

  console.log('');
  console.log(`--apply：经 card-api updatePersonFields 写入 ${result.pending.length} 人（source=${SOURCE}）…`);

  const failures = [];
  for (const p of result.pending) {
    try {
      const fields = p.fields;
      const res = await cardCall(args.apiUrl, key, 'updatePersonFields', {
        person_id: p.card_id,
        fields,
        source: SOURCE,
      });
      const back = await cardCall(args.apiUrl, key, 'getPerson', { person_id: p.card_id });
      const after = back.person || {};
      const mismatched = Object.keys(fields).filter((k) => !sameValue(after[k], fields[k]));
      const ok = mismatched.length === 0;
      console.log(
        `  ${p.person_id} card=${p.card_id} version=${res.version} changed=[${(res.changed || []).join(',')}] skipped=[${(res.skipped || []).join(',')}] 回读=${ok ? 'OK' : 'MISMATCH ' + mismatched.join(',')}`
      );
      if (!ok) failures.push({ person_id: p.person_id, mismatched });
    } catch (err) {
      console.log(`  ${p.person_id} card=${p.card_id} 失败：${err.message}`);
      failures.push({ person_id: p.person_id, error: err.message });
    }
  }

  // 写后整体重扫：CARD 现应有全部键 ⇒ 差集必须为 0（幂等自证）
  const afterLocal = await readLocalPersons(secret);
  const afterExport = await cardCall(args.apiUrl, key, 'exportPersons', {});
  const rescan = scan(afterLocal, afterExport.rows || []);
  console.log('');
  console.log(`写后重扫差集：${rescan.pending.length} 人（应为 0）`);

  if (failures.length > 0 || rescan.pending.length > 0) {
    console.error(`修复未通过：失败 ${failures.length} 人、重扫残余 ${rescan.pending.length} 人`);
    process.exitCode = 1;
    return;
  }
  console.log(`全部通过：${result.pending.length} 人写入 + 逐字段回读断言 OK + 重扫 0 残余。`);
}

main().catch((err) => {
  console.error(`repair-admin-edit-card-sync 失败：${err && err.message ? err.message : err}`);
  process.exit(1);
});
