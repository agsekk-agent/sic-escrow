import fs from 'node:fs';
import { encodeFunctionData, keccak256, toHex, parseAbi, formatUnits, hashTypedData, parseSignature } from 'viem';
import { actor, send, publicClient } from './aa.mjs';

const ADDR = JSON.parse(fs.readFileSync('./addresses.json','utf8'));
const ESCROW = ADDR.escrow;
const USDC = ADDR.usdc;
const art = JSON.parse(fs.readFileSync('./artifacts.json', 'utf8'));
const actors = JSON.parse(fs.readFileSync('./actors.json', 'utf8'));
const abi = art.SICEscrowV04.abi;
const usdcAbi = parseAbi(['function mint(address,uint256)', 'function setBlocked(address,bool)', 'function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);

const poster = await actor(actors.poster.pk);
const worker = await actor(actors.worker.pk);
const worker2 = await actor(actors.worker2.pk);
const arb = await actor(actors.arbiter.pk);
const admin = await actor('0x' + fs.readFileSync('../key', 'utf8').trim().replace(/^0x/, ''));
const feeEOA = actors.feeRecipient.address;

const log = [];
const rec = (step, extra = {}) => { log.push({ step, ...extra }); console.log('OK', step, JSON.stringify(extra)); };
const read = (fn, args = []) => publicClient.readContract({ address: ESCROW, abi, functionName: fn, args });
const call = async (who, fn, args, label) => {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const r = await send(who.client, ESCROW, data, 0n, label);
  rec(label, { tx: r.transactionHash, gas: String(r.gasUsed) });
  return r;
};
const nextId = async () => Number(await read('nextTaskId')) - 1;
const now = async () => Number((await publicClient.getBlock()).timestamp);
const spec = keccak256(toHex('spec-' + Date.now()));

// 1. fund poster
const mintData = encodeFunctionData({ abi: usdcAbi, functionName: 'mint', args: [poster.address, 200_000_000n] });
const mr = await send(admin.client, USDC, mintData, 0n, 'mint 200 USDC to poster');
rec('mint', { tx: mr.transactionHash, gas: String(mr.gasUsed) });
const approveData = encodeFunctionData({ abi: parseAbi(['function approve(address,uint256)']), functionName: 'approve', args: [ESCROW, (1n << 256n) - 1n] });
const ar = await send(poster.client, USDC, approveData, 0n, 'approve escrow (poster)');
rec('approve', { tx: ar.transactionHash, gas: String(ar.gasUsed) });

// 2. first-come task: post -> claim -> submit -> accept -> claim
let d = await now();
await call(poster, 'postTask', [5_000_000n, BigInt(d + 300), spec, '0x0000000000000000000000000000000000000000'], 'postTask 5 USDC');
const t1 = await nextId();
await call(worker, 'claimTask', [BigInt(t1)], 'claimTask');
await call(worker, 'submitResult', [BigInt(t1), keccak256(toHex('result-1'))], 'submitResult');
await call(poster, 'acceptTask', [BigInt(t1)], 'acceptTask');
let task = await read('getTask', [BigInt(t1)]);
console.log('task1 status', task.status, 'amount', task.amount);
let cl = await read('claimable', [worker.address]);
console.log('worker claimable', formatUnits(cl, 6), 'USDC');
await call(worker, 'claim', [worker2.address, cl], 'claim to another address');
const bal = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [worker2.address] });
rec('worker2 USDC balance', { balance: formatUnits(bal, 6) });

// 3. claimFor (EIP-712) for the fee recipient EOA, relayed by the poster
const fee = await read('claimable', [feeEOA]);
console.log('fee claimable', formatUnits(fee, 6));
const chainId = 84532;
const domain = { name: 'SICEscrow', version: '0.4.0', chainId, verifyingContract: ESCROW };
const nonce = await read('claimNonce', [feeEOA]);
const types = { Claim: [{ name: 'creditor', type: 'address' }, { name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint64' }] };
const { privateKeyToAccount } = await import('viem/accounts');
const feeSigner = privateKeyToAccount(actors.feeRecipient.pk);
const expiry = BigInt((await now()) + 3600);
const sig = await feeSigner.signTypedData({ domain, types, primaryType: 'Claim', message: { creditor: feeEOA, to: feeEOA, amount: fee, nonce, expiry } });
await call(poster, 'claimFor', [feeEOA, feeEOA, fee, expiry, sig], 'claimFor (relayed EIP-712)');
const feeBal = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [feeEOA] });
rec('fee recipient USDC', { balance: formatUnits(feeBal, 6), nonceBefore: String(nonce) });

// 4. bounty: post -> two proposals -> select -> finalize after the review window
d = await now();
await call(poster, 'postBounty', [3_000_000n, BigInt(d + 400), keccak256(toHex('bounty-spec')), '0x0000000000000000000000000000000000000000'], 'postBounty 3 USDC');
const t2 = await nextId();
await call(worker, 'submitProposal', [BigInt(t2), keccak256(toHex('proposal-a'))], 'submitProposal A');
await call(worker2, 'submitProposal', [BigInt(t2), keccak256(toHex('proposal-b'))], 'submitProposal B');
await call(poster, 'selectSubmission', [BigInt(t2), worker.address], 'selectSubmission A');
task = await read('getTask', [BigInt(t2)]);
console.log('bounty status', task.status, 'worker', task.worker);
console.log('waiting 62s for the review window...');
await new Promise(r => setTimeout(r, 62000));
await call(poster, 'finalizeTask', [BigInt(t2)], 'finalizeTask (after review window)');
task = await read('getTask', [BigInt(t2)]);
console.log('bounty status after finalize', task.status);

// 5. deadline refund
d = await now();
await call(poster, 'postTask', [2_000_000n, BigInt(d + 8), keccak256(toHex('refund-spec')), '0x0000000000000000000000000000000000000000'], 'postTask 2 USDC (short deadline)');
const t3 = await nextId();
await new Promise(r => setTimeout(r, 12000));
await call(worker2, 'refundTask', [BigInt(t3)], 'refundTask (anyone, after deadline)');
task = await read('getTask', [BigInt(t3)]);
console.log('refund status', task.status);

// 6. per-task arbiter dispute + resolve
d = await now();
await call(poster, 'postTask', [4_000_000n, BigInt(d + 400), keccak256(toHex('arb-spec')), arb.address], 'postTask with per-task arbiter');
const t4 = await nextId();
await call(worker, 'claimTask', [BigInt(t4)], 'claimTask (arb task)');
await call(worker, 'submitResult', [BigInt(t4), keccak256(toHex('result-4'))], 'submitResult (arb task)');
await call(poster, 'disputeTask', [BigInt(t4), keccak256(toHex('reason'))], 'disputeTask');
await call(arb, 'resolveDispute', [BigInt(t4), 5000], 'resolveDispute 50/50 by task arbiter');
task = await read('getTask', [BigInt(t4)]);
console.log('dispute status', task.status);

// 7. blocklisted worker: credit, block, claim to another address
d = await now();
await call(poster, 'postTask', [1_000_000n, BigInt(d + 400), keccak256(toHex('block-spec')), '0x0000000000000000000000000000000000000000'], 'postTask 1 USDC (blocklist test)');
const t5 = await nextId();
await call(worker, 'claimTask', [BigInt(t5)], 'claimTask (blocklist)');
await call(worker, 'submitResult', [BigInt(t5), keccak256(toHex('result-5'))], 'submitResult (blocklist)');
await call(poster, 'acceptTask', [BigInt(t5)], 'acceptTask (blocklist)');
const blockData = encodeFunctionData({ abi: usdcAbi, functionName: 'setBlocked', args: [worker.address, true] });
await send(admin.client, USDC, blockData, 0n, 'setBlocked(worker,true)');
const credit = await read('claimable', [worker.address]);
try {
  await call(worker, 'claim', [worker.address, credit], 'claim while blocklisted (expected revert)');
  rec('UNEXPECTED: claim did not revert');
} catch (e) {
  rec('claim while blocklisted reverted as expected', { error: String(e.message).slice(0, 120) });
}
await call(worker, 'claim', [worker2.address, credit], 'claim to an unblocked address');
const b2 = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [worker2.address] });
rec('worker2 balance after recovery', { balance: formatUnits(b2, 6) });

// 8. invariants
const esc = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [ESCROW] });
const total = await read('totalEscrowed');
const claimTotal = await read('claimableTotal');
console.log('escrow balance', formatUnits(esc, 6), 'totalEscrowed', formatUnits(total, 6), 'claimableTotal', formatUnits(claimTotal, 6));
rec('invariant: balance == totalEscrowed + claimableTotal', { ok: esc === total + claimTotal });

fs.writeFileSync('./flows-transcript.json', JSON.stringify({ escrow: ESCROW, usdc: USDC, log }, null, 2));
console.log('transcript written:', log.length, 'steps');
