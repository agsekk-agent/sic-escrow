// Proof that the patched claimFor serves a smart-contract creditor through ERC-1271.
import fs from 'node:fs';
import { encodeFunctionData, keccak256, toHex, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { actor, send, publicClient } from './aa.mjs';
const FACTORY='0x4e59b44847b379578588920cA78FbF26c0B4956C';
const art=JSON.parse(fs.readFileSync('./artifacts.json','utf8'));
const actors=JSON.parse(fs.readFileSync('./actors.json','utf8'));
const addr=JSON.parse(fs.readFileSync('./addresses.json','utf8'));
const abi=art.SICEscrowV04.abi;
const usdcAbi=parseAbi(['function balanceOf(address) view returns (uint256)','function approve(address,uint256)']);
const admin=await actor('0x'+fs.readFileSync('./key','utf8').trim().replace(/^0x/,''));
const poster=await actor(actors.poster.pk);
const arb=await actor(actors.arbiter.pk);
const ownerKey=privateKeyToAccount(actors.worker.pk);

async function deploy(name, argsHex, seed) {
  const ic=art[name].bytecode+argsHex.slice(2);
  const { keccak256: k, getContractAddress, toHex: h } = await import('viem');
  const salt=k(h(seed));
  const a=getContractAddress({opcode:'CREATE2',from:FACTORY,salt,bytecode:ic});
  const r=await send(admin.client, FACTORY, salt+ic.slice(2), 0n, name+' deploy');
  console.log(name, a, 'gas', String(r.gasUsed));
  return a;
}
const { encodeAbiParameters, parseAbiParameters } = await import('viem');
const escrow=await deploy('SICEscrowV04', encodeAbiParameters(parseAbiParameters('address,address,address,uint16,uint64,bool'),
  [addr.usdc, actors.feeRecipient.address, arb.address, 50, 60n, false]), 'sicescrowv04-1271');
const wallet=await deploy('Mock1271Wallet', encodeAbiParameters(parseAbiParameters('address'), [ownerKey.address]), 'mock1271-wallet');

const call=async(w,a,fn,args,l)=>{const d=encodeFunctionData({abi:a,functionName:fn,args});return send(w.client,typeof a==='object'&&a.length?ESCROW:ESCROW,d,0n,l);};
const read=(fn,args=[])=>publicClient.readContract({address:escrow,abi,functionName:fn,args});
const d=Number((await publicClient.getBlock()).timestamp);
// approve + post + assign
let data=encodeFunctionData({abi:usdcAbi,functionName:'approve',args:[escrow,(1n<<256n)-1n]});
await send(poster.client, addr.usdc, data, 0n, 'approve patched escrow');
data=encodeFunctionData({abi,functionName:'postTask',args:[1_000_000n,BigInt(d+900),keccak256(toHex('1271-spec')),'0x0000000000000000000000000000000000000000']});
await send(poster.client, escrow, data, 0n, 'postTask 1 USDC');
const id=Number(await read('nextTaskId'))-1;
data=encodeFunctionData({abi,functionName:'assignWorker',args:[BigInt(id),wallet]});
await send(poster.client, escrow, data, 0n, 'assignWorker = mock 1271 wallet');
// the contract worker submits through its own execute()
const inner=encodeFunctionData({abi,functionName:'submitResult',args:[BigInt(id),keccak256(toHex('r'))]});
const walletAbi=art.Mock1271Wallet.abi;
data=encodeFunctionData({abi:walletAbi,functionName:'execute',args:[escrow,inner]});
await send(admin.client, wallet, data, 0n, 'wallet.execute(submitResult)');
data=encodeFunctionData({abi,functionName:'acceptTask',args:[BigInt(id)]});
await send(poster.client, escrow, data, 0n, 'acceptTask');
const credit=await read('claimable',[wallet]);
console.log('credited to the contract creditor', credit);
// sign EIP-712 as the owner, relay with a different account
const nonce=await read('claimNonce',[wallet]);
const expiry=BigInt(d+3600);
const domain={name:'SICEscrow',version:'0.4.0',chainId:84532,verifyingContract:escrow};
const types={Claim:[{name:'creditor',type:'address'},{name:'to',type:'address'},{name:'amount',type:'uint256'},{name:'nonce',type:'uint256'},{name:'expiry',type:'uint64'}]};
const recipient=actors.worker2.address;
const sig=await ownerKey.signTypedData({domain,types,primaryType:'Claim',message:{creditor:wallet,to:recipient,amount:credit,nonce,expiry}});
data=encodeFunctionData({abi,functionName:'claimFor',args:[wallet,recipient,credit,expiry,sig]});
const r=await send(poster.client, escrow, data, 0n, 'claimFor relayed for the 1271 creditor');
const bal=await publicClient.readContract({address:addr.usdc,abi:usdcAbi,functionName:'balanceOf',args:[recipient]});
console.log('recipient USDC', bal, 'nonce now', await read('claimNonce',[wallet]));
// negative control: wrong signer
const bad=await (await import('viem/accounts')).privateKeyToAccount(actors.worker2.pk).signTypedData({domain,types,primaryType:'Claim',message:{creditor:wallet,to:recipient,amount:1n,nonce:await read('claimNonce',[wallet]),expiry}});
try { await send(poster.client, escrow, encodeFunctionData({abi,functionName:'claimFor',args:[wallet,recipient,1n,expiry,bad]}), 0n, 'claimFor with the wrong signer (expect revert)'); }
catch (e) { console.log('wrong signer reverted as expected:', (String(e.message).match(/reason: (0x[0-9a-f]+)/)||[])[1]); }
fs.writeFileSync('./claimfor-1271.json', JSON.stringify({escrow, wallet, credit: String(credit), recipient, tx: r.transactionHash, gas: String(r.gasUsed) }, null, 2));
console.log(JSON.stringify({escrow, wallet, tx: r.transactionHash}, null, 1));
