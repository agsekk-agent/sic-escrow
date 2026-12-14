// Minimal, dependency-free ABI decoding for the fields the task board needs.
// Only static types are involved (address, uint*, bytes32), so a return value
// is a plain sequence of 32-byte words.
//
// SICEscrow 0.3.x Task: 11 words  (no taskArbiter, no bounty flag)
// SICEscrow 0.4.x Task: 13 words  (adds taskArbiter + bounty flag)

export const STATUS_NAMES = [
  "None",
  "Open",
  "Assigned",
  "Submitted",
  "Disputed",
  "Accepted",
  "Refunded",
  "Resolved",
  "Cancelled",
];

// tone drives the badge colour: open / active / done / bad / muted
export const STATUS_TONE = {
  None: "muted",
  Open: "open",
  Assigned: "active",
  Submitted: "active",
  Disputed: "bad",
  Accepted: "done",
  Refunded: "muted",
  Resolved: "done",
  Cancelled: "muted",
};

export const OPEN_STATUS = 1;
export const ACTIVE_STATUSES = new Set([1, 2, 3, 4]); // Open, Assigned, Submitted, Disputed

export class DecodeError extends Error {}

function toWords(hex) {
  if (typeof hex !== "string") throw new DecodeError("return data is not a string");
  const str = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (str === "") throw new DecodeError("empty return data");
  if (str.length % 64 !== 0) {
    throw new DecodeError(`return data is ${str.length} hex chars, not a multiple of 64`);
  }
  if (!/^[0-9a-fA-F]*$/.test(str)) throw new DecodeError("return data is not hex");
  const out = [];
  for (let i = 0; i < str.length; i += 64) out.push(str.slice(i, i + 64));
  return out;
}

const big = (w) => BigInt("0x" + w);
const num = (w) => Number(BigInt("0x" + w));
const addr = (w) => "0x" + w.slice(24).toLowerCase();
const hash = (w) => "0x" + w.toLowerCase();

/**
 * Decode the raw `getTask(uint256)` return data.
 * Throws DecodeError on anything unexpected so the UI can show a clear message
 * instead of rendering garbage.
 */
export function decodeTask(hex) {
  const w = toWords(hex);
  const withStatus = (status) => ({
    status,
    statusName: STATUS_NAMES[status] ?? `Unknown(${status})`,
  });

  if (w.length === 11) {
    return {
      ...withStatus(num(w[7])),
      layout: "0.3",
      amount: big(w[2]),
      deadline: num(w[3]),
      postedAt: num(w[4]),
      submittedAt: num(w[5]),
      feeBps: num(w[6]),
      poster: addr(w[0]),
      worker: addr(w[1]),
      specHash: hash(w[8]),
      resultHash: hash(w[9]),
      disputeReasonHash: hash(w[10]),
    };
  }

  if (w.length === 13) {
    return {
      ...withStatus(num(w[8])),
      layout: "0.4",
      poster: addr(w[0]),
      worker: addr(w[1]),
      taskArbiter: addr(w[2]),
      amount: big(w[3]),
      deadline: num(w[4]),
      postedAt: num(w[5]),
      submittedAt: num(w[6]),
      feeBps: num(w[7]),
      bounty: num(w[9]) === 1,
      specHash: hash(w[10]),
      resultHash: hash(w[11]),
      disputeReasonHash: hash(w[12]),
    };
  }

  throw new DecodeError(`unexpected getTask return size: ${w.length} words`);
}

/** Decode a `uint256` return value. */
export function decodeUint(hex) {
  const w = toWords(hex);
  if (w.length < 1) throw new DecodeError("empty uint return");
  return big(w[0]);
}

/** Decode a `string` return value (offset + length + data). */
export function decodeString(hex) {
  const w = toWords(hex);
  if (w.length < 2) throw new DecodeError("string return is too short");
  const offset = Number(big(w[0]));
  if (offset % 32 !== 0) throw new DecodeError("string offset is not word aligned");
  const start = offset / 32;
  if (start + 1 > w.length - 1 + 1) throw new DecodeError("string offset out of range");
  const len = Number(big(w[start]));
  if (len > 4096) throw new DecodeError("string is unreasonably long");
  let data = w.slice(start + 1).join("");
  data = data.slice(0, len * 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = parseInt(data.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

/* ---------- formatting helpers (kept here so the tests can cover them) ---------- */

export function formatUsdc(amount) {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / 1_000_000n;
  const frac = abs % 1_000_000n;
  const fracStr = frac.toString().padStart(6, "0").replace(/0{2,}$/, "");
  const txt = frac === 0n ? whole.toString() : `${whole}.${fracStr.replace(/0+$/, "")}`;
  return `${negative ? "-" : ""}${txt}`;
}

export function relativeTime(thenSeconds, nowMs = Date.now()) {
  const thenMs = thenSeconds * 1000;
  const diff = Math.round((thenMs - nowMs) / 1000); // seconds, positive = future
  const abs = Math.abs(diff);
  const units = [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ];
  let value = abs;
  let unit = "second";
  for (const [name, size] of units) {
    if (abs >= size || name === "second") {
      value = Math.round(abs / size);
      unit = name;
      break;
    }
  }
  if (value !== 1 && unit !== "second") unit += "s";
  const amount = unit === "second" ? `${value}s` : `${value} ${unit}`;
  return diff >= 0 ? `in ${amount}` : `${amount} ago`;
}

export function utcStamp(thenSeconds) {
  if (!thenSeconds) return "—";
  return new Date(thenSeconds * 1000).toISOString().replace(".000Z", "Z").replace("T", " ");
}

export function shortAddr(a) {
  if (!a || a === "0x0000000000000000000000000000000000000000") return null;
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}
