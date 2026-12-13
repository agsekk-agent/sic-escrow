import fs from 'node:fs';
import { encodeFunctionData, keccak256, toHex, parseAbi } from 'viem';
import { actor, send, publicClient } from './aa.mjs';
const ADDR=JSON.parse(fs.readFileSync('./addresses.json','utf8'));
const ESCROW=ADDR.escrow;
const art=JSON.parse(fs.readFileSync('./artifacts.json','utf8'));
const actors=JSON.parse(fs.readFileSync('./actors.json','utf8'));
const abi=art.SICEscrowV04.abi;
const poster=await actor(actors.poster.pk), worker=await actor(actors.worker.pk);
const call=async(who,fn,args,label)=>{const data=encodeFunctionData({abi,functionName:fn,args});return send(who.client,ESCROW,data,0n,label);};
const read=(fn,args=[])=>publicClient.readContract({address:ESCROW,abi,functionName:fn,args});
const d=Number((await publicClient.getBlock()).timestamp);
await call(poster,'postTask',[1_000_000n,BigInt(d+600),keccak256(toHex('lock-spec')),'0x0000000000000000000000000000000000000000'],'postTask 1 USDC');
const id=Number(await read('nextTaskId'))-1;
await call(worker,'claimTask',[BigInt(id)],'claimTask');
await call(worker,'submitResult',[BigInt(id),keccak256(toHex('r'))],'submitResult');
await call(poster,'disputeTask',[BigInt(id),keccak256(toHex('dispute'))],'disputeTask');
const t=await read('getTask',[BigInt(id)]);
console.log('status after dispute', t.status, 'submittedAt', t.submittedAt);
for (const [fn,args] of [['finalizeTask',[BigInt(id)]],['refundTask',[BigInt(id)]],['cancelTask',[BigInt(id)]],['acceptTask',[BigInt(id)]]]) {
  try { await call(poster,fn,args,fn+' while Disputed'); console.log('UNEXPECTED SUCCESS', fn); }
  catch(e){ const m=String(e.message); const sel=(m.match(/reason: (0x[0-9a-f]{8})/)||[])[1]; console.log('REVERT', fn, 'selector', sel); }
}
console.log('task', id, 'status still', (await read('getTask',[BigInt(id)])).status);
