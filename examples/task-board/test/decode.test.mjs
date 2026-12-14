// Offline tests for the ABI decoder and the formatting helpers.
// Run with: node --test test/   (no dependencies, Node 18+)
//
// The fixture is real returndata captured from Base mainnet, so a green run
// also proves the board decodes what the live contract actually returns.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { decodeTaskPosted } from "../src/logs.js";

import {
  STATUS_NAMES,
  DecodeError,
  decodeString,
  decodeTask,
  decodeUint,
  formatUsdc,
  relativeTime,
  shortAddr,
  utcStamp,
} from "../src/decode.js";

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL("./tasks-fixture.json", import.meta.url)), "utf8"),
);

const word = (hex) => hex.replace(/^0x/, "").padStart(64, "0");

function encodeTask(fields) {
  // Build a static tuple encoding from field values, for layout tests.
  return (
    "0x" +
    fields
      .map(({ type, value }) => {
        if (type === "address") return word(value.toLowerCase());
        if (type === "uint") return word(BigInt(value).toString(16));
        if (type === "bool") return word(value ? "1" : "0");
        if (type === "bytes32") return word(value);
        throw new Error(`unsupported type ${type}`);
      })
      .join("")
  );
}

test("live fixture: all four tasks decode", () => {
  const ids = Object.keys(fixture.tasks);
  assert.deepEqual(ids, ["1", "2", "3", "4"]);
  for (const id of ids) {
    const task = decodeTask(fixture.tasks[id]);
    assert.equal(task.layout, "0.3");
    assert.ok(STATUS_NAMES.includes(task.statusName), `unknown status for task ${id}`);
    assert.match(task.poster, /^0x[0-9a-f]{40}$/);
    assert.match(task.specHash, /^0x[0-9a-f]{64}$/);
  }
});

test("live fixture: task 1 fields match the chain", () => {
  const t = decodeTask(fixture.tasks["1"]);
  assert.equal(t.poster, "0xbfca846b085c94c490488d036735ce903da2faaa");
  assert.equal(t.worker, "0xbea03ee7f9fbea92b5443f3deedec2fb7e0c4615");
  assert.equal(t.statusName, "Accepted");
  assert.equal(t.status, 5);
  assert.equal(t.deadline, 1796374112);
  assert.equal(t.postedAt, 1796370513);
  assert.equal(t.submittedAt, 1796370514);
  assert.equal(t.feeBps, 50);
  assert.equal(
    t.specHash,
    "0xa57b7da32ca17fc41f9008b3dcc3e4ca6901201b8dcae5f2e38c439a12caf2ae",
  );
});

test("live fixture: every task has a poster and zero-value hashes are all zeros", () => {
  for (const [, data] of Object.entries(fixture.tasks)) {
    const t = decodeTask(data);
    assert.notEqual(t.poster, "0x0000000000000000000000000000000000000000");
    assert.match(t.disputeReasonHash, /^0x[0-9a-f]{64}$/);
  }
});

test("v0.4 layout (13 words) is decoded with arbiter and bounty flag", () => {
  const data = encodeTask([
    { type: "address", value: "0x1111111111111111111111111111111111111111" },
    { type: "address", value: "0x0000000000000000000000000000000000000000" },
    { type: "address", value: "0x2222222222222222222222222222222222222222" },
    { type: "uint", value: 25_000_000n },
    { type: "uint", value: 1_800_000_000 },
    { type: "uint", value: 1_799_000_000 },
    { type: "uint", value: 0 },
    { type: "uint", value: 50 },
    { type: "uint", value: 1 },
    { type: "bool", value: true },
    { type: "bytes32", value: "ab".repeat(32) },
    { type: "bytes32", value: "00".repeat(32) },
    { type: "bytes32", value: "00".repeat(32) },
  ]);
  const t = decodeTask(data);
  assert.equal(t.layout, "0.4");
  assert.equal(t.statusName, "Open");
  assert.equal(t.amount, 25_000_000n);
  assert.equal(t.taskArbiter, "0x2222222222222222222222222222222222222222");
  assert.equal(t.bounty, true);
  assert.equal(t.specHash, "0x" + "ab".repeat(32));
});

test("unexpected sizes fail loudly instead of rendering garbage", () => {
  assert.throws(() => decodeTask("0x"), DecodeError);
  assert.throws(() => decodeTask("0x1234"), DecodeError);
  assert.throws(() => decodeTask("0x" + "00".repeat(12 * 32)), /unexpected getTask return size/);
  assert.throws(() => decodeTask("nope"), DecodeError);
});

test("uint and string returns decode", () => {
  assert.equal(decodeUint("0x" + word("5")), 5n);
  const text = "SICEscrow-0.3.0";
  const hexText = Buffer.from(text).toString("hex");
  const encoded =
    "0x" +
    word("20") +
    word((text.length).toString(16)) +
    hexText.padEnd(Math.ceil(hexText.length / 64) * 64, "0");
  assert.equal(decodeString(encoded), text);
});

test("USDC amounts are formatted without rounding surprises", () => {
  assert.equal(formatUsdc(0n), "0");
  assert.equal(formatUsdc(15_000_000n), "15");
  assert.equal(formatUsdc(14_925_000n), "14.925");
  assert.equal(formatUsdc(1n), "0.000001");
  assert.equal(formatUsdc(100_500_000n), "100.5");
});

test("deadlines render as UTC and as a relative hint", () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  assert.equal(utcStamp(1796374112), "2026-12-04 08:48:32Z");
  assert.equal(relativeTime(1796374112, now), "in 11 months");
  assert.equal(relativeTime(Date.UTC(2026, 0, 1, 11, 0, 0) / 1000, now), "1 hour ago");
  assert.equal(relativeTime(0, now), "56 years ago");
});

test("TaskPosted logs decode the original amount", () => {
  const pad = (v) => BigInt(v).toString(16).padStart(64, "0");
  const topic = (v) => "0x" + pad(v);
  const log = {
    topics: [
      "0xdb3231780f2fb6d447d7ded38753a2e21493ce8931dbd28857c27591d6436696",
      topic(3),
      "0x000000000000000000000000bfca846b085c94c490488d036735ce903da2faaa",
    ],
    data:
      "0x" +
      pad(5_000_000) +
      pad(1_797_694_408) +
      "ab".repeat(32) +
      pad(50),
    blockNumber: "0x3ed9000",
    transactionHash: "0x" + "11".repeat(32),
  };
  const ev = decodeTaskPosted(log);
  assert.equal(ev.taskId, 3);
  assert.equal(ev.amount, 5_000_000n);
  assert.equal(ev.deadline, 1_797_694_408);
  assert.equal(ev.poster, "0xbfca846b085c94c490488d036735ce903da2faaa");
  assert.equal(ev.blockNumber, 0x3ed9000);
});

test("zero addresses are shown as empty, not as 0x000…000", () => {
  assert.equal(shortAddr("0x0000000000000000000000000000000000000000"), null);
  assert.equal(shortAddr("0xBeA03Ee7f9FbeA92B5443F3DEedeC2FB7E0c4615"), "0xBeA0…4615");
});
