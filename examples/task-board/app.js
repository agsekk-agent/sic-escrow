import {
  ACTIVE_STATUSES,
  OPEN_STATUS,
  STATUS_NAMES,
  STATUS_TONE,
  decodeString,
  decodeTask,
  decodeUint,
  formatUsdc,
  relativeTime,
  shortAddr,
  utcStamp,
} from "./src/decode.js";
import { BASE_CHAIN_ID, DEFAULT_RPCS, RpcClient, SELECTORS } from "./src/rpc.js";
import { DEFAULT_DEPLOY_BLOCK, fetchPostedAmounts } from "./src/logs.js";

const DEFAULT_CONTRACT = "0x6a156bb17046cb941b79ac7691b242163f98a472";
const BASESCAN = "https://basescan.org";
const AUTO_REFRESH_MS = 60_000;
// Endpoint used only for the optional eth_getLogs scan (50k-block windows).
const LOG_RPCS = ["https://base-rpc.publicnode.com"];

const params = new URLSearchParams(location.search);
const CONTRACT = (params.get("contract") || DEFAULT_CONTRACT).trim();
const ENDPOINTS = (params.get("rpc") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const state = {
  tasks: [],
  filter: "all",
  query: "",
  loading: false,
  error: null,
  endpoint: null,
  meta: { version: null, feeBps: null, nextTaskId: null },
  lastUpdated: null,
  deployBlock: Number(params.get("fromBlock") || DEFAULT_DEPLOY_BLOCK),
  autoRefresh: false,
  progress: null,
  posted: new Map(),
  logs: { state: "idle", scanned: 0, total: 0, error: null, endpoint: null },
};

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const client = new RpcClient(ENDPOINTS.length ? ENDPOINTS : DEFAULT_RPCS, {
  onEndpointChange(url) {
    state.endpoint = url;
    renderFooter();
  },
});
state.endpoint = client.endpoint();

/* ------------------------------- loading ------------------------------- */

async function load() {
  const controller = new AbortController();
  load.controller?.abort();
  load.controller = controller;

  state.loading = true;
  state.error = null;
  state.progress = null;
  render();

  try {
    const head = await client.batch([
      { to: CONTRACT, data: SELECTORS.nextTaskId },
      { to: CONTRACT, data: SELECTORS.version },
      { to: CONTRACT, data: SELECTORS.feeBps },
    ], { signal: controller.signal });

    const nextTaskId = decodeUint(head[0]);
    let version = null;
    try {
      version = decodeString(head[1]);
    } catch {
      version = "(unreadable)";
    }
    const feeBps = decodeUint(head[2]);
    state.meta = { version, feeBps: Number(feeBps), nextTaskId: Number(nextTaskId) };

    const ids = [];
    for (let id = 1; id < Number(nextTaskId); id++) ids.push(id);

    const calls = ids.map((id) => ({
      to: CONTRACT,
      data: SELECTORS.getTask + id.toString(16).padStart(64, "0"),
    }));

    const raw = await client.mapCalls(calls, {
      signal: controller.signal,
      batchSize: 6,
      gapMs: 120,
      onBatch(done, total) {
        state.progress = { done, total };
        renderProgress();
      },
    });

    const tasks = [];
    let failed = 0;
    ids.forEach((id, i) => {
      try {
        tasks.push({ id, ...decodeTask(raw[i]) });
      } catch (err) {
        failed++;
        console.warn(`task ${id}: ${err.message}`);
      }
    });
    tasks.sort((a, b) => b.id - a.id);

    state.tasks = tasks;
    state.failed = failed;
    state.lastUpdated = new Date();
    state.loading = false;
    state.progress = null;
    render();
    if (params.get("logs") !== "0") loadPostedAmounts();
    else state.logs.state = "off";
  } catch (err) {
    if (err?.name === "AbortError") return;
    state.loading = false;
    state.progress = null;
    state.error = describeError(err);
    render();
  }
}

async function loadPostedAmounts() {
  if (state.logs.state === "loading") return;
  state.logs = { state: "loading", scanned: 0, total: 0, error: null, endpoint: null };
  render();
  const logClient = new RpcClient([...LOG_RPCS, ...(ENDPOINTS.length ? ENDPOINTS : DEFAULT_RPCS)]);
  try {
    const posted = await fetchPostedAmounts(logClient, {
      contract: CONTRACT,
      fromBlock: state.deployBlock,
      onProgress(p) {
        state.logs.scanned = p.scanned;
        state.logs.total = Math.max(p.to - p.from, 1);
        renderAmountsOnly();
        renderStats();
      },
    });
    state.posted = posted;
    state.logs.state = "done";
    state.logs.error = null;
    state.logs.endpoint = logClient.endpoint();
  } catch (err) {
    state.logs.state = "error";
    state.logs.error = err?.message || String(err);
    console.warn("posting-amount scan failed:", err);
  }
  render();
}

/** Cheap refresh used while the log scan streams in. */
function renderAmountsOnly() {
  const tbody = $("rows");
  for (const tr of tbody.querySelectorAll("tr[data-status]")) {
    const id = Number(tr.querySelector(".task-id a")?.textContent?.replace("#", ""));
    const task = state.tasks.find((t) => t.id === id);
    if (task) tr.children[2].innerHTML = amountCell(task);
  }
  renderFooter();
}

function describeError(err) {
  if (err?.name === "RpcError" || err?.message) {
    const bits = [err.message];
    if (err.status === 429) bits.unshift("The public RPC is rate limiting us.");
    else if (err.status) bits.unshift(`RPC responded with status ${err.status}.`);
    if (err.endpoint) bits.push(`Last endpoint: ${err.endpoint}`);
    return bits.join(" ");
  }
  return String(err);
}

/* ------------------------------- rendering ------------------------------ */

function visibleTasks() {
  const q = state.query.trim().toLowerCase();
  return state.tasks.filter((t) => {
    if (state.filter === "open" && t.status !== OPEN_STATUS) return false;
    if (state.filter === "active" && !ACTIVE_STATUSES.has(t.status)) return false;
    if (state.filter === "closed" && (ACTIVE_STATUSES.has(t.status) || t.status === 0)) return false;
    if (state.filter.startsWith("status:") && t.statusName !== state.filter.slice(7)) return false;
    if (!q) return true;
    return (
      String(t.id) === q ||
      t.poster.includes(q) ||
      t.worker.includes(q) ||
      t.specHash.toLowerCase().includes(q) ||
      t.statusName.toLowerCase().includes(q)
    );
  });
}

function countByStatus() {
  const map = new Map(STATUS_NAMES.map((n) => [n, 0]));
  for (const t of state.tasks) map.set(t.statusName, (map.get(t.statusName) || 0) + 1);
  return map;
}

function statusBadge(t) {
  const tone = STATUS_TONE[t.statusName] || "muted";
  return `<span class="badge status-${tone}">${esc(t.statusName)}</span>`;
}

function addrCell(a, label) {
  if (!a || a === "0x0000000000000000000000000000000000000000") {
    return `<span class="empty" title="No ${label} yet">—</span>`;
  }
  return `<a class="addr" href="${BASESCAN}/address/${a}" target="_blank" rel="noopener noreferrer"
      title="${esc(a)} (${esc(label)})">${esc(shortAddr(a))}</a>`;
}

function deadlineCell(t) {
  if (!t.deadline) return `<span class="empty">—</span>`;
  const overdue = t.deadline * 1000 < Date.now() && ACTIVE_STATUSES.has(t.status);
  return `<time datetime="${new Date(t.deadline * 1000).toISOString()}"
      class="${overdue ? "overdue" : ""}">${esc(utcStamp(t.deadline))} UTC</time>
    <span class="rel">${esc(relativeTime(t.deadline))}${overdue ? " · overdue" : ""}</span>`;
}

function amountCell(t) {
  const posted = state.posted.get(t.id);
  if (posted) {
    return `<span class="mono amount">${esc(formatUsdc(posted.amount))} <span class="unit">USDC</span></span>
      <span class="rel">escrow ${esc(formatUsdc(t.amount))}</span>`;
  }
  const note = state.logs.state === "loading" ? "posting amount…" : state.logs.state === "error" ? "escrow only" : "escrow";
  return `<span class="mono amount">${esc(formatUsdc(t.amount))} <span class="unit">USDC</span></span>
    <span class="rel">${esc(note)}</span>`;
}

function row(t) {
  const openClass = t.status === OPEN_STATUS ? "is-open" : "";
  return `<tr class="${openClass}" data-status="${esc(t.statusName)}">
    <td data-label="Task" class="mono task-id">
      <a href="${BASESCAN}/address/${CONTRACT}#readContract" target="_blank" rel="noopener noreferrer"
         title="Open the contract on BaseScan to read getTask(${t.id})">#${t.id}</a>
    </td>
    <td data-label="Status">${statusBadge(t)}</td>
    <td data-label="Amount">${amountCell(t)}</td>
    <td data-label="Deadline">${deadlineCell(t)}</td>
    <td data-label="Poster">${addrCell(t.poster, "poster")}</td>
    <td data-label="Worker">${addrCell(t.worker, "worker")}</td>
    <td data-label="specHash" class="mono hash">
      <span title="${esc(t.specHash)}">${esc(t.specHash.slice(0, 10))}…${esc(t.specHash.slice(-6))}</span>
    </td>
  </tr>`;
}

function renderStats() {
  const total = state.tasks.length;
  const open = state.tasks.filter((t) => t.status === OPEN_STATUS).length;
  const active = state.tasks.filter((t) => ACTIVE_STATUSES.has(t.status) && t.status !== OPEN_STATUS).length;
  const escrowed = state.tasks
    .filter((t) => ACTIVE_STATUSES.has(t.status))
    .reduce((sum, t) => sum + t.amount, 0n);
  const postedTotal = [...state.posted.values()].reduce((sum, p) => sum + p.amount, 0n);
  const cards = [
    ["Tasks", total],
    ["Open", open],
    ["In progress", active],
    ["USDC in escrow", formatUsdc(escrowed)],
    ["USDC posted", state.logs.state === "done" ? formatUsdc(postedTotal) : "—"],
  ];
  $("stats").innerHTML = cards
    .map(
      ([label, value], i) =>
        `<div class="stat${i === 1 && open > 0 ? " accent" : ""}">
          <span class="stat-label">${label}</span>
          <span class="stat-value">${esc(value)}</span>
        </div>`,
    )
    .join("");
}

function renderFilters() {
  const counts = countByStatus();
  const opts = [
    ["all", `All tasks (${state.tasks.length})`],
    ["open", `Open (${counts.get("Open") || 0})`],
    ["active", `In progress (${state.tasks.filter((t) => ACTIVE_STATUSES.has(t.status) && t.status !== OPEN_STATUS).length})`],
    ["closed", `Closed (${state.tasks.filter((t) => !ACTIVE_STATUSES.has(t.status) && t.status !== 0).length})`],
    ...STATUS_NAMES.filter((n) => n !== "None" && (counts.get(n) || 0) > 0).map((n) => [
      `status:${n}`,
      `Only ${n} (${counts.get(n)})`,
    ]),
  ];
  $("filter").innerHTML = opts
    .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`)
    .join("");
  $("filter").value = state.filter;
}

function render() {
  renderFilters();
  renderStats();

  const versionEl = $("contractVersion");
  versionEl.textContent = state.meta.version ?? (state.loading ? "loading…" : "unknown");
  versionEl.title = state.meta.version || "";
  $("fee").textContent =
    state.meta.feeBps == null ? "—" : `${(state.meta.feeBps / 100).toFixed(2)}%`;
  $("contractLink").textContent = `${CONTRACT.slice(0, 8)}…${CONTRACT.slice(-6)}`;
  $("contractLink").href = `${BASESCAN}/address/${CONTRACT}`;
  $("contractLink").title = CONTRACT;

  const banner = $("banner");
  if (state.error) {
    banner.hidden = false;
    banner.className = "banner error";
    banner.innerHTML = `<strong>Could not read the contract.</strong>
      <span>${esc(state.error)}</span>
      <button type="button" id="retry">Try again</button>`;
    $("retry")?.addEventListener("click", load);
  } else if (state.loading && state.tasks.length === 0) {
    banner.hidden = false;
    banner.className = "banner info";
    banner.innerHTML = `<span class="spinner" aria-hidden="true"></span>
      <span>Reading ${esc(CONTRACT.slice(0, 10))}… from the chain. <span id="progress">${esc(progressText())}</span></span>`;
  } else if (state.failed) {
    banner.hidden = false;
    banner.className = "banner warn";
    banner.innerHTML = `<span>${state.failed} task(s) could not be decoded and were skipped.</span>`;
  } else {
    banner.hidden = true;
    banner.innerHTML = "";
  }

  const rows = visibleTasks();
  const tbody = $("rows");
  if (rows.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">
      ${state.loading ? "Loading tasks…" : state.tasks.length ? "No task matches this filter." : "No tasks yet."}
    </td></tr>`;
  } else {
    tbody.innerHTML = rows.map(row).join("");
  }
  $("count").textContent = state.loading
    ? progressText()
    : `${rows.length} of ${state.tasks.length} task${state.tasks.length === 1 ? "" : "s"}`;

  $("refresh").disabled = state.loading;
  renderFooter();
}

function progressText() {
  if (!state.progress) return state.meta.nextTaskId ? `0/${Math.max(state.meta.nextTaskId - 1, 0)} tasks` : "";
  return `${state.progress.done}/${state.progress.total} tasks`;
}

function renderProgress() {
  const el = $("progress");
  if (el) el.textContent = progressText();
}

function renderFooter() {
  const logsLabel =
    state.logs.state === "loading"
      ? `posting amounts ${Math.round((state.logs.scanned / (state.logs.total || 1)) * 100)}%`
      : state.logs.state === "done"
        ? `posting amounts from logs (${state.posted.size})`
        : state.logs.state === "error"
          ? "posting amounts unavailable"
          : "";
  const parts = [
    `endpoint <code>${esc(state.endpoint || "—")}</code>`,
    ...(logsLabel ? [esc(logsLabel)] : []),
    state.lastUpdated
      ? `updated ${esc(state.lastUpdated.toISOString().slice(11, 19))} UTC`
      : "not loaded yet",
    `${client.stats.calls} contract call${client.stats.calls === 1 ? "" : "s"} this session`,
  ];
  $("footer-meta").innerHTML = parts.join(" · ");
}

/* ------------------------------- wiring -------------------------------- */

$("refresh").addEventListener("click", load);
$("filter").addEventListener("change", (e) => {
  state.filter = e.target.value;
  render();
});
$("search").addEventListener("input", (e) => {
  state.query = e.target.value;
  render();
});
$("auto").addEventListener("change", (e) => {
  state.autoRefresh = e.target.checked;
  clearInterval(load.timer);
  if (state.autoRefresh) load.timer = setInterval(load, AUTO_REFRESH_MS);
});
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(CONTRACT);
    $("copy").textContent = "copied";
    setTimeout(() => ($("copy").textContent = "copy"), 1200);
  } catch {
    $("copy").textContent = "n/a";
  }
});
$("year").textContent = new Date().getFullYear();
document.title = `SIC task board · Base ${BASE_CHAIN_ID}`;

load();
