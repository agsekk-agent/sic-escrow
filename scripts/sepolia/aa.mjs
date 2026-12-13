import { privateKeyToAccount } from 'viem/accounts';
import { createPublicClient, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { toSimpleSmartAccount } from 'permissionless/accounts';
import { createSmartAccountClient } from 'permissionless';
import { createPimlicoClient } from 'permissionless/clients/pimlico';

export const KEY=process.env.PIMLICO_KEY || 'pim_2kZdfYXBAxcmYvaPAyZb3Y';
export const entryPoint={address:'0x0000000071727De22E5E9d8BAf0edAc6f37da032',version:'0.7'};
export const chain=baseSepolia;
export const url=`https://api.pimlico.io/v2/${chain.id}/rpc?apikey=${KEY}`;
export const publicClient=createPublicClient({chain,transport:http()});

export async function actor(pk) {
  const owner=privateKeyToAccount(pk);
  const account=await toSimpleSmartAccount({owner,client:publicClient,entryPoint});
  const pimlico=createPimlicoClient({transport:http(url),entryPoint});
  const client=createSmartAccountClient({account,chain,bundlerTransport:http(url),paymaster:pimlico,
    userOperation:{estimateFeesPerGas:async()=>(await pimlico.getUserOperationGasPrice()).fast}});
  return { owner, account, client, address: account.address };
}

export async function send(client, to, data, value=0n, label='') {
  const hash=await client.sendUserOperation({calls:[{to,data,value}]});
  const r=await client.waitForUserOperationReceipt({hash,timeout:180000});
  console.log(`${label} tx=${r.receipt.transactionHash} gas=${r.receipt.gasUsed} ok=${r.success}`);
  if(!r.success) throw new Error('reverted: '+label);
  return r.receipt;
}
