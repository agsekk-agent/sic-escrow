// Compile SICEscrowV04 + the test USDC with solc 0.8.26 (via_ir, optimizer 200).
// Requires lib/openzeppelin-contracts (forge install, or: git clone --depth 1 -b v5.3.0
// https://github.com/OpenZeppelin/openzeppelin-contracts lib/openzeppelin-contracts).
import solc from 'solc';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('../../');
const here = path.resolve('.');
const sources = {};
for (const f of [
  path.join(ROOT, 'contracts/SICEscrowV04.sol'),
  path.join(ROOT, 'src/SicSupportedChain.sol'),
  path.join(here, 'contracts/MockUSDC.sol'),
  path.join(here, 'contracts/Mock1271Wallet.sol'),
]) sources[f] = { content: fs.readFileSync(f, 'utf8') };

function findImports(p) {
  const cands = [
    path.join(ROOT, 'lib', p.replace('@openzeppelin/contracts/', 'openzeppelin-contracts/contracts/')),
    path.join(ROOT, p),
    path.join(here, 'node_modules', p),
  ];
  for (const c of cands) if (fs.existsSync(c)) return { contents: fs.readFileSync(c, 'utf8') };
  return { error: 'not found: ' + p };
}

const input = {
  language: 'Solidity',
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: 'cancun',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errs = (out.errors || []).filter(e => e.severity === 'error');
if (errs.length) { console.error(errs.map(e => e.formattedMessage).join('\n')); process.exit(1); }
const arts = {};
for (const cs of Object.values(out.contracts)) for (const [name, c] of Object.entries(cs)) {
  if (!c.evm.bytecode.object) continue;
  arts[name] = { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object };
}
fs.writeFileSync('./artifacts.json', JSON.stringify(arts));
console.log('SICEscrowV04', (arts.SICEscrowV04.bytecode.length - 2) / 2, 'bytes; MockUSDC', (arts.MockUSDC.bytecode.length - 2) / 2, 'bytes');
