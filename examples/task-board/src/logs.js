// Recovering the *posted* task amount from `TaskPosted` logs.
//
// `getTask(id).amount` is the amount still held in escrow, so it reads 0 for
// every settled task. The original amount only lives in the TaskPosted event.
// Scanning logs is optional: the board renders fine without it, and this module
// is only reached when posting amounts are requested.

export const TASK_POSTED_TOPIC =
  "0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96";

// Block the contract was deployed in (verified by binary search on eth_getCode:
// 65,900,533 has no code, 65,900,534 does). Only used to start the log scan.
export const DEFAULT_DEPLOY_BLOCK = 65_900_534;

const MAX_WINDOW = 50_000; // largest range the public Base RPCs accept
const MIN_WINDOW = 2_000;
const MAX_WINDOWS = 400; // hard stop so a scan can never hammer an endpoint

const hex = (n) => "0x" + n.toString(16);
const word = (s) => BigInt("0x" + s.slice(2).slice(0, 64));

/**
 * Decode a TaskPosted log: amount, deadline, specHash and fee snapshot sit in
 * `data`; taskId and poster are indexed topics.
 */
export function decodeTaskPosted(log) {
  const taskId = Number(word(log.topics[1] ?? "0x0"));
  const data = (log.data || "0x").slice(2);
  if (data.length < 4 * 64) throw new Error("TaskPosted log has unexpected data length");
  const words = [];
  for (let i = 0; i < data.length; i += 64) words.push(data.slice(i, i + 64));
  return {
    taskId,
    poster: "0x" + (log.topics[2] ?? "").slice(26).toLowerCase(),
    amount: BigInt("0x" + words[0]),
    deadline: Number(BigInt("0x" + words[1])),
    specHash: "0x" + words[2],
    feeBps: Number(BigInt("0x" + words[3])),
    blockNumber: Number(log.blockNumber),
    txHash: log.transactionHash,
  };
}

/**
 * Scan TaskPosted logs for a contract. Windows are fetched in small batches,
 * and the window shrinks on hardware/endpoint errors instead of giving up.
 *
 * @returns {Promise<Map<number, {amount: bigint, txHash: string, blockNumber: number}>>}
 */
export async function fetchPostedAmounts(
  client,
  { contract, fromBlock = DEFAULT_DEPLOY_BLOCK, toBlock, signal, onProgress, batchSize = 4, gapMs = 140 },
) {
  const head = toBlock ?? (await latestBlock(client, signal));
  const posted = new Map();
  let window = MAX_WINDOW;
  let start = fromBlock;
  let windows = 0;

  onProgress?.({ from: fromBlock, to: head, scanned: 0 });

  while (start <= head) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (++windows > MAX_WINDOWS) break;

    const ranges = [];
    for (let i = 0; i < batchSize && start <= head; i++) {
      const end = Math.min(start + window - 1, head);
      ranges.push([start, end]);
      start = end + 1;
    }

    const calls = ranges.map(([a, b]) => ({
      method: "eth_getLogs",
      params: [
        {
          address: contract,
          fromBlock: hex(a),
          toBlock: hex(b),
          topics: [TASK_POSTED_TOPIC],
        },
      ],
    }));

    let logs;
    try {
      const raw = await client.batch(calls, { signal });
      logs = raw.flatMap((item) => (Array.isArray(item) ? item : []));
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      if (window <= MIN_WINDOW) throw err;
      // Endpoint refused the range (or died): shrink and retry the same start.
      start = ranges[0][0];
      window = Math.max(MIN_WINDOW, Math.floor(window / 2));
      continue;
    }

    for (const log of logs) {
      try {
        const ev = decodeTaskPosted(log);
        posted.set(ev.taskId, { amount: ev.amount, txHash: ev.txHash, blockNumber: ev.blockNumber });
      } catch {
        /* a malformed log should not sink the scan */
      }
    }

    onProgress?.({ from: fromBlock, to: head, scanned: Math.min(start - 1, head) - fromBlock });
    await new Promise((r) => setTimeout(r, gapMs));
  }

  onProgress?.({ from: fromBlock, to: head, scanned: head - fromBlock, done: true });
  return posted;
}

async function latestBlock(client, signal) {
  const body = await client.raw("eth_blockNumber", [], { signal });
  return Number(BigInt(body));
}
