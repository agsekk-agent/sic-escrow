import { privateKeyToAccount } from 'viem/accounts';
import { createPublicClient, http, encodeAbiParameters, parseAbiParameters, keccak256, getContractAddress, toHex } from 'viem';
import { baseSepolia } from 'viem/chains';
import { toSimpleSmartAccount } from 'permissionless/accounts';
import { createSmartAccountClient } from 'permissionless';
import { createPimlicoClient } from 'permissionless/clients/pimlico';
import fs from 'node:fs';

const KEY='pim_2kZdfYXBAxcmYvaPAyZb3Y';
const FACTORY='0x4e59b44847b379578588920cA78FbF26c0B4956C';
const pk='0x'+fs.readFileSync('../key','utf8').trim();
const owner=privateKeyToAccount(pk);
const entryPoint={address:'0x0000000071727De22E5E9d8BAf0edAc6f37da032',version:'0.7'};
const chain=baseSepolia;
const url=`https://api.pimlico.io/v2/${chain.id}/rpc?apikey=${KEY}`;
const publicClient=createPublicClient({chain,transport:http()});
const pimlico=createPimlicoClient({transport:http(url),entryPoint});
const account=await toSimpleSmartAccount({owner,client:publicClient,entryPoint});
const client=createSmartAccountClient({account,chain,bundlerTransport:http(url),paymaster:pimlico,
  userOperation:{estimateFeesPerGas:async()=>(await pimlico.getUserOperationGasPrice()).fast}});
const art=JSON.parse(fs.readFileSync('./artifacts.json','utf8'));

function initcode(name, args='0x') { return art[name].bytecode + (args === '0x' ? '' : args.slice(2)); }
async function deploy(name, saltSeed, args='0x') {
  const ic = initcode(name, args);
  const salt = keccak256(toHex(saltSeed));
  const addr = getContractAddress({ opcode: 'CREATE2', from: FACTORY, salt, bytecode: ic });
  const data = salt + ic.slice(2);
  const hash = await client.sendUserOperation({ calls: [{ to: FACTORY, data, value: 0n }] });
  const r = await client.waitForUserOperationReceipt({ hash, timeout: 180000 });
  const code = await publicClient.getCode({ address: addr });
  console.log(name, '->', addr, 'tx', r.receipt.transactionHash, 'codeBytes', (code.length - 2) / 2, 'gasUsed', r.receipt.gasUsed);
  return { name, addr, tx: r.receipt.transactionHash, gasUsed: r.receipt.gasUsed };
}
const out = [];
out.push(await deploy('MockUSDC', 'mockusdc-v1'));
const usdc = out[0].addr;
const args = encodeAbiParameters(
  parseAbiParameters('address, address, address, uint16, uint64, bool'),
  [usdc, process.env.FEE_RECIPIENT || owner.address, process.env.ARBITER || owner.address, 50, 604800n, false]
);
out.push(await deploy('SICEscrowV04', 'sicescrowv04-draft-v1', args));
fs.writeFileSync('./addresses.json', JSON.stringify({ chain: 'base-sepolia', chainId: 84532, usdc, escrow: out[1].addr, deployments: out.map(d => ({ ...d, gasUsed: String(d.gasUsed) })) }, null, 2));
console.log(JSON.stringify(out, null, 1));
