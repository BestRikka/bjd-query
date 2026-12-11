#!/usr/bin/env node
/**
 * 布吉岛批量查询 · 命令行版（Node 18+）
 * ------------------------------------------------------------
 * 为什么能用：Node 不是浏览器，根本没有同源策略/CORS 这回事，
 * 所以可以直接请求 api.mcbjd.net，不需要任何代理。
 *
 * 用法示例：
 *   node 命令行查询.mjs --token=你的token
 *   node 命令行查询.mjs --token=xxx --mode=gamestats --gametype=bedwars
 *   node 命令行查询.mjs --token=xxx --ids=我的玩家.txt --interval=3000
 *
 * Token 也可以放在同目录的 token.txt 里，或环境变量 BJD_TOKEN。
 * 玩家列表默认读同目录的「玩家列表.txt」，每行一个昵称或 UUID。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/* ---------------- 参数解析 ---------------- */
const args = {};
for (const raw of process.argv.slice(2)) {
  const m = raw.match(/^--([^=]+)=(.*)$/);
  if (m) args[m[1]] = m[2];
  else if (raw === '--help' || raw === '-h') args.help = '1';
}

if (args.help) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
  process.exit(0);
}

const MODE = (args.mode || 'gamelog').toLowerCase();          // gamelog | gamestats
const ID_TYPE = (args['id-type'] || 'username').toLowerCase(); // username | uuid
const GAMETYPE = args.gametype || 'bedwars';
const SUBTYPE = args.subtype || 'all';
const PAGE = String(args.page || '1');
const INTERVAL = Number(args.interval || 3000);
const BASE = (args.base || 'https://api.mcbjd.net/v2').replace(/\/+$/, '');

/* ---------------- Token ---------------- */
let TOKEN = args.token || process.env.BJD_TOKEN || '';
if (!TOKEN) {
  const tFile = path.join(HERE, 'token.txt');
  if (fs.existsSync(tFile)) TOKEN = fs.readFileSync(tFile, 'utf8').trim();
}
if (!TOKEN) {
  console.error('✗ 缺少 Token：用 --token=xxx，或在本目录放 token.txt，或设置环境变量 BJD_TOKEN');
  process.exit(1);
}

/* ---------------- 玩家列表 ---------------- */
const idsFile = path.resolve(HERE, args.ids || '玩家列表.txt');
if (!fs.existsSync(idsFile)) {
  console.error('✗ 找不到玩家列表文件：' + idsFile);
  console.error('  请创建它，每行一个玩家昵称或 UUID。');
  process.exit(1);
}

const IDS = [...new Set(
  fs.readFileSync(idsFile, 'utf8')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
)];
if (!IDS.length) {
  console.error('✗ 玩家列表是空的');
  process.exit(1);
}

/* ---------------- 请求 ---------------- */
const ENDPOINT = BASE + (MODE === 'gamestats' ? '/gamestats' : '/gamelog/user');

function buildBody(id) {
  if (MODE === 'gamestats') {
    return { [ID_TYPE]: id, gametype: GAMETYPE, subtype: SUBTYPE };
  }
  return { [ID_TYPE]: id, page: PAGE };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('接口   : ' + ENDPOINT);
console.log('模式   : ' + (MODE === 'gamestats' ? `游戏数据(${GAMETYPE}/${SUBTYPE})` : '对局记录')
            + ' · ID 类型 ' + ID_TYPE);
console.log('间隔   : ' + INTERVAL + 'ms（约 ' + Math.round(60000 / INTERVAL) + ' 次/分钟）');
console.log('玩家数 : ' + IDS.length);
console.log('--------------------------------------------------');

const results = [];
let okCount = 0;
let failCount = 0;

for (let i = 0; i < IDS.length; i++) {
  const id = IDS[i];
  const started = Date.now();
  const record = {
    index: i + 1,
    playerId: id,
    timestamp: new Date().toISOString(),
    httpStatus: null,
    status: 'failed',
    durationMs: null,
    response: null,
    error: null
  };

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        // 官方文档要求的请求头
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + TOKEN
      },
      body: JSON.stringify(buildBody(id))
    });

    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }

    record.httpStatus = res.status;
    record.durationMs = Date.now() - started;
    record.response = json !== null ? json : text;

    const apiCode = json && typeof json.code !== 'undefined' ? Number(json.code) : null;
    const ok = res.ok && (apiCode === null || apiCode === 200);

    if (ok) {
      record.status = 'success';
      okCount++;
      const summary = json && json.message ? String(json.message) : (json ? 'code ' + json.code : 'OK');
      console.log(`[${i + 1}/${IDS.length}] ✓ ${id}  ${res.status}  ${summary}  (${record.durationMs}ms)`);
    } else {
      record.error = 'HTTP ' + res.status;
      if (res.status === 401 || res.status === 403) {
        record.error += ' · Token 无效或已过期';
      }
      failCount++;
      console.log(`[${i + 1}/${IDS.length}] ✗ ${id}  ${record.error}`);

      // Token 无效就不要继续浪费请求额度了
      if (res.status === 401 || res.status === 403) {
        results.push(record);
        console.error('✗ 鉴权失败，已中止剩余 ' + (IDS.length - i - 1) + ' 个');
        break;
      }
    }
  } catch (err) {
    record.error = '请求异常：' + (err && err.message ? err.message : String(err));
    failCount++;
    console.log(`[${i + 1}/${IDS.length}] ✗ ${id}  ${record.error}`);
  }

  results.push(record);

  if (i < IDS.length - 1) await sleep(INTERVAL);
}

/* ---------------- 写结果 ---------------- */
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const outName = `查询结果_${MODE}_${stamp}.json`;
const payload = {
  exportedAt: new Date().toISOString(),
  api: { endpoint: ENDPOINT, mode: MODE, idType: ID_TYPE, gametype: MODE === 'gamestats' ? GAMETYPE : undefined, subtype: MODE === 'gamestats' ? SUBTYPE : undefined, page: MODE === 'gamelog' ? PAGE : undefined, intervalMs: INTERVAL },
  summary: { total: IDS.length, queried: results.length, success: okCount, failed: failCount },
  results
};
fs.writeFileSync(path.join(HERE, outName), JSON.stringify(payload, null, 2), 'utf8');

console.log('--------------------------------------------------');
console.log(`完成：成功 ${okCount} · 失败 ${failCount} · 已查 ${results.length}/${IDS.length}`);
console.log('结果已保存：' + outName);
console.log('提示：把这个 JSON 用网页版「导入结果」打开，就能看图表化的列表。');
