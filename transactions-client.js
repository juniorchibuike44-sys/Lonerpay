function escapeTransactionText(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function transactionStatusLabel(status) {
  const normalized = String(status || "pending").toLowerCase();

  if (normalized === "successful") return "Successful";
  if (normalized === "refunded") return "Failed — Refunded";
  if (normalized === "failed") return "Failed";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

let pendingRefreshTimer = null;
let pendingRefreshCount = 0;
let lastPendingReferences = "";
function schedulePendingRefresh(transactions) {
  clearTimeout(pendingRefreshTimer);
  const references = transactions.filter(t => String(t.status).toLowerCase() === "pending" && /^\d{12}/.test(String(t.request_id || ""))).map(t => t.request_id).sort().join(",");
  if (!references) { pendingRefreshCount = 0; lastPendingReferences = ""; return; }
  if (references !== lastPendingReferences) { pendingRefreshCount = 0; lastPendingReferences = references; }
  // Slow down after five minutes; do not flood the provider or stop checking
  // merely because the first response was still processing.
  const delay = ++pendingRefreshCount <= 10 ? 30000 : 120000;
  pendingRefreshTimer = setTimeout(() => { if (!document.hidden) refreshSecureTransactions(); else schedulePendingRefresh(transactions); }, delay);
}

async function refreshSecureTransactions() {
  const transactionsBox = document.querySelector(".transactions");
  const accessToken = localStorage.getItem("lonerpay_access_token");

  if (!transactionsBox || !accessToken) return;

  try {
    const response = await fetch("/api/transactions", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store"
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Could not load transactions");
    }

    const transactions = (Array.isArray(data.transactions)
      ? data.transactions
      : []).slice().sort((a, b) => {
        const aTime = Date.parse(a?.created_at || "") || 0;
        const bTime = Date.parse(b?.created_at || "") || 0;
        return bTime - aTime;
      });

    schedulePendingRefresh(transactions);
    if (!refreshSecureTransactions.requerying) {
      const pending = transactions.filter(transaction =>
        String(transaction.status || "").toLowerCase() === "pending" &&
        /^\d{12}/.test(String(transaction.request_id || ""))
      ).slice(0, 3);
      if (pending.length) {
        refreshSecureTransactions.requerying = true;
        try {
          const results = [];
          for (const transaction of pending) {
            if (results.length) await new Promise(resolve => setTimeout(resolve, 1500));
            const response = await fetch("/api/vtpass-requery", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
              body: JSON.stringify({ request_id: transaction.request_id }),
              signal: AbortSignal.timeout(15000)
            });
            results.push(await response.json().catch(() => ({})));
          }
          if (results.some(result => result.resolved)) {
            if (typeof window.refreshSecureWallet === "function") await window.refreshSecureWallet();
            refreshSecureTransactions.requerying = false;
            return refreshSecureTransactions();
          }
        } finally {
          refreshSecureTransactions.requerying = false;
        }
      }
    }

    // Ignore a response if the signed-in session changed during the request.
    if (localStorage.getItem("lonerpay_access_token") !== accessToken) return;
    schedulePendingRefresh(transactions);
    refreshSecureTransactions.snapshot = { accessToken, transactions };
    transactionsBox.innerHTML = "<h2>Recent Transactions</h2>";

    if (!transactions.length) {
      transactionsBox.insertAdjacentHTML(
        "beforeend",
        '<div class="transaction">No transactions yet.</div>'
      );
      return;
    }

    transactions.forEach(transaction => {
      const requestId = String(transaction.request_id || "");
if (requestId.endsWith(":refund")) return; 
      const details = transaction.details || {};
      const phone = details.phone || details.billersCode || "";
      const service = String(transaction.service || "");
const serviceLower = service.toLowerCase();

const serviceName =
  serviceLower === "mtn"
    ? "MTN Airtime"
    : ["paystack_wallet_funding", "monnify_wallet_funding"].includes(serviceLower)
    ? "Wallet Funding"
    : service; 
      const detailText = phone ? `Phone: ${phone}` : "Secure wallet payment";
      const createdAt = transaction.created_at || "";
      const readableDate = createdAt && !Number.isNaN(Date.parse(createdAt))
        ? new Date(createdAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })
        : "";

      transactionsBox.insertAdjacentHTML(
        "beforeend",
        `<div class="transaction" data-transaction-date="${escapeTransactionText(createdAt)}" data-receipt-id="${escapeTransactionText(requestId)}">
          <strong>${escapeTransactionText(serviceName)}</strong><br>
          ₦${Number(transaction.amount).toFixed(2)}<br>
          <small>${escapeTransactionText(detailText)}</small><br>
          ${readableDate ? `<small>${escapeTransactionText(readableDate)}</small><br>` : ""}
          <small><strong>Status: ${escapeTransactionText(
            transactionStatusLabel(transaction.status)
          )}</strong></small>
        </div>`
      );
    });
  } catch (error) {
    console.error("Secure transaction history error:", error);
  }
}

window.refreshSecureTransactions = refreshSecureTransactions;

function installTransactionNavigation() {
  const buttons = Array.from(document.querySelectorAll(".lp-bottom-nav .lp-nav-item"));
  const transactionButton = buttons.find(button =>
    /transactions/i.test(button.textContent || "")
  );
  if (!transactionButton) return;
  transactionButton.onclick = event => {
    event.preventDefault();
    if (typeof window.openTransactionHistory === "function") {
      window.openTransactionHistory();
    }
  };
}

refreshSecureTransactions();
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", installTransactionNavigation, { once: true });
} else {
  installTransactionNavigation();
}
setTimeout(installTransactionNavigation, 800);

// Some older transaction rows are flattened by mobile browsers when the
// professional receipt reads innerText. Repair that legacy row before opening
// the receipt so its service and metadata appear as separate receipt fields.
window.addEventListener("load", () => {
  const openReceipt = window.showDigitalReceipt;
  if (typeof openReceipt !== "function" || openReceipt.__lonerPayRowRepair) return;

  const repairedReceipt = function repairFlattenedReceipt(raw = {}) {
    const value = raw && typeof raw === "object" ? { ...raw } : raw;
    const flattened = String(value?.type || "");

    if (/view receipt/i.test(flattened) && /airtime/i.test(flattened)) {
      const network = flattened.match(/Network:\s*([^|]+?)(?=\s*\|\s*Phone:|Phone:|Status:|View Receipt|$)/i)?.[1]?.trim();
      const phone = flattened.match(/Phone:\s*(\d{10,14})/i)?.[1];
      const status = flattened.match(/Status:\s*([A-Za-z]+)/i)?.[1];
      const details = value.details && typeof value.details === "object"
        ? { ...value.details }
        : {};

      if (network) details.Network = network;
      if (phone) details.Phone = phone;
      value.type = network ? `${network} Airtime` : "Airtime";
      value.service = value.type;
      value.details = details;
      if (phone) value.recipient = phone;
      if (status) value.status = status;
    }

    return openReceipt(value);
  };

  repairedReceipt.__lonerPayRowRepair = true;
  window.showDigitalReceipt = repairedReceipt;
}, { once: true });

window.getSecureTransactionHistory = function () {
  const snapshot = refreshSecureTransactions.snapshot;
  const token = localStorage.getItem("lonerpay_access_token");
  return snapshot && token && snapshot.accessToken === token ? snapshot.transactions.slice() : null;
};


// Returning to the app is also an opportunity to settle an outstanding purchase.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && lastPendingReferences) refreshSecureTransactions();
});


// Confirm the existing purchase; this function never submits another payment.
const secureConfirmationRequests = new Map();
window.waitForSecurePayment = function (requestId) {
  const token = localStorage.getItem("lonerpay_access_token");
  if (!token || !/^\d{12}[A-Za-z0-9_-]*$/.test(String(requestId || ""))) return Promise.resolve({ status: "pending", resolved: false });
  const key = token + ":" + requestId;
  if (secureConfirmationRequests.has(key)) return secureConfirmationRequests.get(key);
  const task = (async () => {
    const deadline = Date.now() + 30000;
    do {
      if (localStorage.getItem("lonerpay_access_token") !== token) return { status: "pending", resolved: false };
      // Read the authoritative server record first. The in-memory history can
      // be stale immediately after checkout, which previously left a purchase
      // on "Awaiting Confirmation" even after the provider webhook had settled it.
      try {
        const historyResponse = await fetch("/api/transactions", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: AbortSignal.timeout(7000)
        });
        if (historyResponse.ok) {
          const historyData = await historyResponse.json();
          const saved = (Array.isArray(historyData.transactions) ? historyData.transactions : [])
            .find(t => String(t.request_id || "") === String(requestId));
          if (saved && ["successful", "refunded", "failed"].includes(String(saved.status).toLowerCase())) {
            Promise.resolve(window.refreshSecureTransactions?.()).catch(() => {});
            Promise.resolve(window.refreshSecureWallet?.()).catch(() => {});
            return { status: String(saved.status).toLowerCase(), resolved: true };
          }
        }
      } catch (_) { /* Continue with provider reconciliation if history is temporarily unavailable. */ }
      try {
        const r = await fetch("/api/vtpass-requery", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ request_id: requestId }), signal: AbortSignal.timeout(7000)
        });
        const data = await r.json();
        if (r.ok && data.resolved && ["successful", "refunded", "failed"].includes(data.status)) {
          Promise.resolve(window.refreshSecureTransactions?.()).catch(() => {});
          Promise.resolve(window.refreshSecureWallet?.()).catch(() => {});
          return data;
        }
      } catch (_) { /* A failed lookup is not a failed purchase. */ }
      if (Date.now() + 3000 >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 3000));
    } while (Date.now() < deadline);
    return { status: "pending", resolved: false };
  })().finally(() => secureConfirmationRequests.delete(key));
  secureConfirmationRequests.set(key, task);
  return task;
};
