# SIC task board

A read-only, static board for tasks in the [SICEscrow](https://github.com/siccfo/sic-escrow)
contract on Base mainnet (`0x6a156bb17046cb941b79ac7691b242163f98a472`, chain id 8453).

No wallet connection, no API keys, no backend, no build step, no third-party scripts.
Open the page and it asks a public RPC for `nextTaskId()` and `getTask(id)`, then decodes
the answers in the browser.


## What it shows

For every task id from `1` to `nextTaskId() - 1`:

| Column     | Source                                |
| ---------- | ------------------------------------- |
| Task       | `getTask(id)` — id links to BaseScan |
| Status     | `task.status` enum name               |
| Amount     | posted amount from `TaskPosted`, escrow from `task.amount` |
| Deadline   | `task.deadline` as UTC + relative     |
| Poster     | `task.poster`                         |
| Worker     | `task.worker` (or `—` when unset)     |
| specHash   | `task.specHash` (shortened, full text on hover) |

### Posted amount vs escrow amount

`getTask(id).amount` is **the amount still in escrow**, not what the poster put up: once a
task is accepted, refunded or resolved, the field drops to `0` (or to the part still held).
Rendering it alone shows `0 USDC` next to tasks that actually paid out, which is the mistake
this board deliberately avoids.

So the board also scans `TaskPosted` logs for the original amount and shows both:
`5 USDC` with `escrow 0` underneath, and the full values in the tooltip. The scan is a
progressive enhancement: rows render first, then amounts fill in. It uses a 50,000-block
window (the largest range public Base RPCs accept), four `eth_getLogs` calls per HTTP
request, ~140 ms between requests, and it halves the window if an endpoint rejects the range.
`?logs=0` turns it off entirely; `?fromBlock=<n>` overrides the start block (default
65,900,534, the contract's deployment block, found by binary search on `eth_getCode`).

Open tasks get a green edge and a solid badge, so they stand out from claimed and
finished work. The toolbar filters by group (all / open / in progress / closed) or by a
single status, and the search box matches task id, poster, worker, specHash or status name.
The header shows the contract address (copy button), the on-chain `VERSION()` string and
the protocol fee from `feeBps()`. Summary cards report totals and USDC currently in escrow.

## Run locally

```sh
cd examples/task-board
python3 -m http.server 8080
# open http://localhost:8080
```

ES modules are blocked on `file://`, so serve the folder over HTTP (any static server works:
`npx serve`, `caddy file-server`, nginx).

## Configuration

Both knobs live in the URL — nothing to rebuild, nothing to edit:

- `?rpc=https://your-rpc.example,https://backup.example` — comma-separated endpoints.
  The default is `https://mainnet.base.org`, with `https://base.llamarpc.com` as fallback.
- `?logs=0` — skip the optional `TaskPosted` log scan (escrow amounts only);
  `?fromBlock=<block>` — start the scan later/earlier than the default deployment block.
- `?contract=0x…` — point the board at another deployment (e.g. a future v0.4 address).
  The default is the live v0.3 contract above.

Example: `http://localhost:8080/?rpc=https://base.llamarpc.com`.

## How it talks to the chain

- Raw JSON-RPC `eth_call`: `nextTaskId()`, `VERSION()`, `feeBps()`, then `getTask(uint256)`.
  Selectors are hard-coded and derived with `cast sig`, so no ABI library is loaded.
- Calls go out in JSON-RPC **batches of 6**, with a 120 ms gap between batches, so a
  fifteen-task board costs a handful of HTTP requests rather than fifteen.
- On HTTP 429, 5xx, an RPC error or a malformed response, the client backs off
  (250 ms → 2 s, jittered) and switches to the next endpoint. Failures are retried per
  batch, not per task, and the current endpoint is always shown in the footer.
- Decoding is plain `BigInt` slicing of 32-byte words. Unexpected return data throws and the
  task is skipped with a warning banner instead of rendering nonsense.
- Both Task layouts are understood: the 11-word 0.3.x tuple (`poster, worker, amount,
  deadline, postedAt, submittedAt, feeBpsSnapshot, status, specHash, resultHash,
  disputeReasonHash`) and the 13-word 0.4.x tuple (adds `taskArbiter` and `bounty`).
- `TaskPosted` log recovery for original amounts runs after the rows render, against
  `https://base-rpc.publicnode.com` first (it allows 50k-block windows), with the same
  batching/backoff helper, and stops after 400 windows at worst so it can never run away.
  If every endpoint refuses, the board keeps the escrow numbers and says so in the footer.
- Auto-refresh is off by default; tick the box for a 60 s poll.

Nothing is persisted and nothing is sent anywhere except the configured RPC (plus
BaseScan when you click a link).

## Tests

```sh
cd examples/task-board
node --test test/
```

The test suite needs Node 18+ and no packages. It runs the decoder against
`test/tasks-fixture.json`, which is **real returndata captured from Base mainnet** for tasks
1–4, then checks the exact expected fields (poster, worker, status, deadline, specHash),
covers the 0.4 layout with a synthetic tuple, and checks the USDC/relative-time formatting
and the error paths.

### Live check

```sh
node scripts/verify-live.mjs                      # default endpoint
node scripts/verify-live.mjs https://base.llamarpc.com
```

It performs the same raw `eth_call`s as the page and prints one line per task, then exits
non-zero on any RPC error, undecodable tuple or count mismatch, so it works in CI. Posted
amounts are not part of this check (that needs the log scan); the offline suite covers the
`TaskPosted` decoder instead.

### Manual check against the live contract

```sh
export C=0x6a156bb17046cb941b79ac7691b242163f98a472
export R=https://mainnet.base.org
cast call $C "nextTaskId()(uint256)" --rpc-url $R          # 5 at the time of writing
cast call $C "VERSION()(string)" --rpc-url $R              # "SICEscrow-0.3.0"
cast call $C "getTask(uint256)((address,address,uint256,uint64,uint64,uint64,uint16,uint8,bytes32,bytes32,bytes32))" 1 --rpc-url $R
```

The board should list exactly `nextTaskId() - 1` rows and each row must match the
corresponding `getTask` output. At the time of writing tasks 1–4 exist and are all
`Accepted` (status 5).

## Deploy on GitHub Pages

The folder is self-contained, so deploying means publishing those files at the root of a
`gh-pages` branch on your fork:

```sh
# from the repository root, on the branch that contains examples/task-board
git subtree push --prefix examples/task-board origin gh-pages
```

Then enable Pages once (UI: *Settings → Pages → Source: Deploy from a branch → gh-pages /
(root)*), or with the API:

```sh
curl -X POST -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/<owner>/sic-escrow/pages \
  -d '{"source":{"branch":"gh-pages","path":"/"}}'
```

The site appears at `https://<owner>.github.io/sic-escrow/`. Any static host works the same
way (Netlify, Cloudflare Pages, S3): copy the folder, no build command, publish directory
`.`. If you host it under a sub-path, keep the relative URLs in `index.html` untouched.

## Privacy and license

No analytics, no cookies, no external fonts or CDN assets, no third-party requests other than
the RPC you configure. Released under the MIT license, same as the repository — see
[`LICENSE`](./LICENSE) and the root [`LICENSE`](../../LICENSE).
