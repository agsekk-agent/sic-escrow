// Live check against Base mainnet: reads nextTaskId()/VERSION()/getTask() with
// raw JSON-RPC (same selectors as the page) and prints the decoded board.
//
//   node scripts/verify-live.mjs
//   node scripts/verify-live.mjs https://base.llamarpc.com
//
// Exits 1 if the RPC rejects a call or a task cannot be decoded.

import { decodeString, decodeTask, decodeUint, formatUsdc, utcStamp } from "../src/decode.js";
import { DEFAULT_RPCS, SELECTORS } from "../src/rpc.js";

const CONTRACT = "0x6a156bb17046cb941b79ac7691b242163f98a472";
const endpoint = process.argv[2] || DEFAULT_RPCS[0];

async function callMany(calls) {
  const body = calls.map((data, i) => ({
    jsonrpc: "2.0",
    id: i + 1,
    method: "eth_call",
    params: [{ to: CONTRACT, data }, "latest"],
  }));
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${endpoint} answered HTTP ${res.status}`);
  const json = await res.json();
  const items = Array.isArray(json) ? json : [json];
  return items.sort((a, b) => a.id - b.id).map((item) => {
    if (item.error) throw new Error(`RPC error on call ${item.id}: ${item.error.message}`);
    return item.result;
  });
}

const head = await callMany([SELECTORS.nextTaskId, SELECTORS.version, SELECTORS.feeBps]);
const nextTaskId = Number(decodeUint(head[0]));
const version = decodeString(head[1]);
const feeBps = Number(decodeUint(head[2]));

console.log(`endpoint  ${endpoint}`);
console.log(`contract  ${CONTRACT}`);
console.log(`version   ${version}`);
console.log(`fee       ${(feeBps / 100).toFixed(2)}%`);
console.log(`tasks     1..${nextTaskId - 1}\n`);

const rows = [];
for (let id = 1; id < nextTaskId; id++) {
  const data = SELECTORS.getTask + id.toString(16).padStart(64, "0");
  const [raw] = await callMany([data]);
  const task = decodeTask(raw);
  rows.push(task);
  console.log(
    `#${id}  ${task.statusName.padEnd(9)}  ${formatUsdc(task.amount).padStart(8)} USDC  ` +
      `deadline ${utcStamp(task.deadline)}  poster ${task.poster}  specHash ${task.specHash.slice(0, 18)}…`,
  );
}

const expected = nextTaskId - 1;
if (rows.length !== expected) {
  console.error(`\nexpected ${expected} tasks, decoded ${rows.length}`);
  process.exit(1);
}
console.log(`\nok: ${rows.length} task(s) decoded from ${version}`);
