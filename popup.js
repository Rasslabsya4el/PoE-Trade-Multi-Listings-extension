const REFRESH_INTERVAL_MS = 1500;
const CHAOS_ICON_PATH = "assets/images/chaos-orb.png";

const elements = {
  refreshButton: document.getElementById("refreshBtn"),
  loadAllButton: document.getElementById("loadAllBtn"),
  statusPill: document.getElementById("statusPill"),
  statusMessage: document.getElementById("statusMessage"),
  updatedAt: document.getElementById("updatedAt"),
  totalListings: document.getElementById("totalListings"),
  uniqueSellers: document.getElementById("uniqueSellers"),
  duplicateSellers: document.getElementById("duplicateSellers"),
  duplicateLots: document.getElementById("duplicateLots"),
  sellerCountBadge: document.getElementById("sellerCountBadge"),
  sellerList: document.getElementById("sellerList"),
  emptyState: document.getElementById("emptyState")
};

let activeTabId = null;
let refreshTimer = null;
let isRefreshing = false;
let lastRenderKey = "";

document.addEventListener("DOMContentLoaded", initializePopup);

async function initializePopup() {
  elements.refreshButton.addEventListener("click", () => {
    refreshScan({ forceRender: true });
  });

  elements.loadAllButton.addEventListener("click", toggleAutoLoad);
  elements.sellerList.addEventListener("click", handleSellerClick);

  await refreshScan({ forceRender: true });

  refreshTimer = window.setInterval(() => {
    refreshScan();
  }, REFRESH_INTERVAL_MS);

  window.addEventListener("unload", () => {
    if (refreshTimer) {
      window.clearInterval(refreshTimer);
      refreshTimer = null;
    }
  });
}

async function refreshScan(options = {}) {
  if (isRefreshing) {
    return;
  }

  isRefreshing = true;
  elements.refreshButton.disabled = true;

  try {
    const activeTab = await getActiveTab();
    activeTabId = activeTab ? activeTab.id : null;

    if (!activeTab || typeof activeTab.id !== "number") {
      resetSummary();
      updateLoadButton(null, false);
      setStatus("error", "No active tab available.");
      updateTimestamp();
      return;
    }

    if (!isTradeTab(activeTab.url)) {
      resetSummary();
      updateLoadButton(null, false);
      setStatus("warn", "Open a Path of Exile trade search results tab.");
      updateTimestamp();
      return;
    }

    const response = await sendMessageToTab(activeTab.id, { type: "GET_GROUPED_LISTINGS" });

    if (!response || !response.ok) {
      resetSummary();
      updateLoadButton(null, true);
      setStatus("error", response && response.error ? response.error : "Failed to read the trade page.");
      updateTimestamp();
      return;
    }

    renderScan(response.data, Boolean(options.forceRender));
    updateTimestamp();
  } catch (error) {
    resetSummary();
    updateLoadButton(null, Boolean(activeTabId));
    setStatus("error", humanizeError(error));
    updateTimestamp();
  } finally {
    isRefreshing = false;
    elements.refreshButton.disabled = false;
  }
}

async function toggleAutoLoad() {
  if (typeof activeTabId !== "number") {
    await refreshScan({ forceRender: true });
    return;
  }

  elements.loadAllButton.disabled = true;

  try {
    const response = await sendMessageToTab(activeTabId, { type: "TOGGLE_AUTO_LOAD" });
    if (!response || !response.ok) {
      setStatus("error", response && response.error ? response.error : "Failed to toggle auto loading.");
    }
  } catch (error) {
    setStatus("error", humanizeError(error));
  } finally {
    await refreshScan({ forceRender: true });
  }
}

async function handleSellerClick(event) {
  const button = event.target.closest(".seller-card");
  if (!button || typeof activeTabId !== "number") {
    return;
  }

  const rowId = button.dataset.rowId;
  if (!rowId) {
    return;
  }

  button.classList.add("dimmed");

  try {
    const response = await sendMessageToTab(activeTabId, {
      type: "FOCUS_LISTING",
      rowId
    });

    if (response && response.ok) {
      setStatus("success", response.message || "Triggered Travel to Hideout for the cheapest listing.");
    } else {
      setStatus("error", response && response.error ? response.error : "Could not focus the selected listing.");
    }
  } catch (error) {
    setStatus("error", humanizeError(error));
  } finally {
    window.setTimeout(() => {
      button.classList.remove("dimmed");
    }, 250);
    updateTimestamp();
  }
}

function renderScan(data, forceRender) {
  const safeData = data || {};
  const renderKey = JSON.stringify({
    supported: safeData.supported,
    totalListings: safeData.totalListings,
    uniqueSellerCount: safeData.uniqueSellerCount,
    duplicateSellerCount: safeData.duplicateSellerCount,
    duplicateListingCount: safeData.duplicateListingCount,
    sellers: safeData.sellers
  });

  if (forceRender || renderKey !== lastRenderKey) {
    lastRenderKey = renderKey;

    elements.totalListings.textContent = formatInteger(safeData.totalListings || 0);
    elements.uniqueSellers.textContent = formatInteger(safeData.uniqueSellerCount || 0);
    elements.duplicateSellers.textContent = formatInteger(safeData.duplicateSellerCount || 0);
    elements.duplicateLots.textContent = formatInteger(safeData.duplicateListingCount || 0);
    elements.sellerCountBadge.textContent = formatInteger(safeData.duplicateSellerCount || 0);

    renderSellerList(Array.isArray(safeData.sellers) ? safeData.sellers : []);
  }

  updateLoadButton(safeData.loader, Boolean(safeData.supported));
  syncStatusFromData(safeData);
}

function renderSellerList(sellers) {
  elements.sellerList.replaceChildren();

  if (!sellers.length) {
    elements.emptyState.classList.add("visible");
    return;
  }

  elements.emptyState.classList.remove("visible");

  sellers.forEach((seller) => {
    const sellerCard = document.createElement("button");
    sellerCard.type = "button";
    sellerCard.className = "seller-card";
    sellerCard.dataset.rowId = seller.primaryRowId || "";
    sellerCard.classList.toggle("visited", Boolean(seller.isVisited));

    const sellerHead = document.createElement("div");
    sellerHead.className = "seller-head";

    const sellerIdentity = document.createElement("div");
    sellerIdentity.className = "seller-identity";

    const sellerNameRow = document.createElement("div");
    sellerNameRow.className = "seller-name-row";

    const sellerName = document.createElement("div");
    sellerName.className = "seller-name";
    sellerName.textContent = seller.displayName || seller.accountName || "Unknown seller";
    sellerNameRow.appendChild(sellerName);

    if (seller.isVisited) {
      const visitedBadge = document.createElement("span");
      visitedBadge.className = "seller-state-badge";
      visitedBadge.textContent = "Visited";
      sellerNameRow.appendChild(visitedBadge);
    }

    sellerIdentity.appendChild(sellerNameRow);

    const countBadge = document.createElement("div");
    countBadge.className = "count-badge";
    countBadge.textContent = `x${formatInteger(seller.totalCount || 0)}`;

    sellerHead.appendChild(sellerIdentity);
    sellerHead.appendChild(countBadge);
    sellerCard.appendChild(sellerHead);

    const sellerBuckets = document.createElement("div");
    sellerBuckets.className = "seller-buckets";

    if (Array.isArray(seller.currencyBuckets) && seller.currencyBuckets.length) {
      seller.currencyBuckets.forEach((bucket) => {
        sellerBuckets.appendChild(buildBucketLine(bucket));
      });
    } else {
      const emptyLine = document.createElement("div");
      emptyLine.className = "bucket-line";
      emptyLine.textContent = "No price data.";
      sellerBuckets.appendChild(emptyLine);
    }

    sellerCard.appendChild(sellerBuckets);

    elements.sellerList.appendChild(sellerCard);
  });
}

function buildBucketLine(bucket) {
  const line = document.createElement("div");
  line.className = "bucket-line";
  const roundedAverage = normalizePrice(bucket.average);
  const roundedMin = normalizePrice(bucket.min);
  const roundedMax = normalizePrice(bucket.max);

  if (roundedAverage === roundedMin && roundedMin === roundedMax) {
    line.appendChild(buildPriceValue(roundedAverage));
    return line;
  }

  line.appendChild(buildPriceSegment("avg", bucket.average));
  line.appendChild(buildBucketSeparator());
  line.appendChild(buildPriceSegment("low", bucket.min));
  line.appendChild(buildBucketSeparator());
  line.appendChild(buildPriceSegment("high", bucket.max));

  return line;
}

function buildPriceSegment(labelText, value) {
  const segment = document.createElement("span");
  segment.className = "bucket-segment";

  const label = document.createElement("span");
  label.className = "bucket-label";
  label.textContent = `${labelText} `;
  segment.appendChild(label);

  segment.appendChild(buildPriceValue(value));

  return segment;
}

function buildPriceValue(value) {
  const wrapper = document.createElement("span");
  wrapper.className = "price-inline";

  const price = document.createElement("span");
  price.textContent = formatNumber(value);
  wrapper.appendChild(price);

  const icon = document.createElement("img");
  icon.className = "chaos-icon";
  icon.src = CHAOS_ICON_PATH;
  icon.alt = "Chaos Orb";
  wrapper.appendChild(icon);

  return wrapper;
}

function buildBucketSeparator() {
  const separator = document.createElement("span");
  separator.className = "bucket-separator";
  separator.textContent = " | ";
  return separator;
}

function updateLoadButton(loader, supported) {
  const isActive = Boolean(loader && loader.active);
  const canUse = supported || isActive;

  elements.loadAllButton.textContent = isActive ? "Stop Load" : "Load All";
  elements.loadAllButton.disabled = !canUse;
}

function syncStatusFromData(data) {
  const loader = data && data.loader ? data.loader : null;

  if (loader && loader.active) {
    setStatus("loading", loader.message || "Loading more results from the trade page...");
    return;
  }

  if (!data || !data.supported) {
    setStatus("warn", data && data.message ? data.message : "This page is not supported.");
    return;
  }

  if (data.pricing && data.pricing.error) {
    setStatus("warn", "Currency rates are unavailable. Using direct page prices only.");
    return;
  }

  if (loader && loader.status === "error") {
    setStatus("error", loader.message || "Auto loading stopped with an error.");
    return;
  }

  if (loader && (loader.status === "done" || loader.status === "stopped")) {
    setStatus(loader.status === "done" ? "success" : "warn", loader.message || "Auto loading finished.");
    return;
  }

  if ((data.totalListings || 0) === 0) {
    setStatus("warn", data.message || "No loaded item listings were found on the current page.");
    return;
  }

  if ((data.duplicateSellerCount || 0) === 0) {
    setStatus("success", "Scan complete. No duplicate sellers were found in the loaded results.");
    return;
  }

  setStatus("success", "Scan complete. Click a seller to jump to the cheapest listing.");
}

function setStatus(kind, message) {
  elements.statusPill.className = `status-pill ${kind}`;
  elements.statusPill.textContent = kind === "success"
    ? "Ready"
    : kind === "loading"
      ? "Loading"
      : kind === "warn"
        ? "Check"
        : kind === "error"
          ? "Error"
          : "Waiting";
  elements.statusMessage.textContent = message;
}

function resetSummary() {
  lastRenderKey = "";
  elements.totalListings.textContent = "0";
  elements.uniqueSellers.textContent = "0";
  elements.duplicateSellers.textContent = "0";
  elements.duplicateLots.textContent = "0";
  elements.sellerCountBadge.textContent = "0";
  elements.sellerList.replaceChildren();
  elements.emptyState.classList.add("visible");
}

function updateTimestamp() {
  elements.updatedAt.textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function isTradeTab(url) {
  return typeof url === "string" && /^https:\/\/(www\.)?pathofexile\.com\/trade\//i.test(url);
}

function getActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(Array.isArray(tabs) ? tabs[0] || null : null);
    });
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function humanizeError(error) {
  const message = error && error.message ? error.message : "Unknown error.";

  if (/Receiving end does not exist/i.test(message)) {
    return "Reload the PoE Trade tab once after enabling the extension, then open the popup again.";
  }

  return message;
}

function formatInteger(value) {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 0
  }).format(Number.isFinite(value) ? value : 0);
}

function formatNumber(value) {
  const safeValue = Number.isFinite(value) ? value : 0;

  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: safeValue % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  }).format(safeValue);
}

function normalizePrice(value) {
  const safeValue = Number.isFinite(value) ? value : 0;
  return Number.parseFloat(safeValue.toFixed(2));
}
