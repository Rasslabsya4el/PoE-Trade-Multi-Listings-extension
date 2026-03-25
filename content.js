(function bootstrapPoEMultiListings() {
  if (window.__poeMultiListingsLoaded) {
    return;
  }

  window.__poeMultiListingsLoaded = true;

  const HIGHLIGHT_STYLE_ID = "poe-multi-listings-highlight-style";
  const HIGHLIGHT_CLASS = "poe-multi-listings-highlight";
  const MAX_AUTO_LOAD_ROWS = 100;
  const RATE_CACHE_TTL_MS = 60 * 60 * 1000;
  const RATE_ERROR_TTL_MS = 30 * 1000;
  const CHAOS_CURRENCY_SLUG = "chaos-orb";
  const autoLoadState = createInitialAutoLoadState();
  const priceContextState = createInitialPriceContextState();
  const visitedSellerKeys = new Set();
  let highlightTimeoutId = null;

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object") {
      return;
    }

    if (message.type === "GET_GROUPED_LISTINGS") {
      void handleGroupedListingsRequest(sendResponse);
      return true;
    }

    if (message.type === "FOCUS_LISTING") {
      sendResponse(focusListing(message.rowId));
      return true;
    }

    if (message.type === "TOGGLE_AUTO_LOAD") {
      sendResponse(toggleAutoLoad());
      return true;
    }
  });

  async function handleGroupedListingsRequest(sendResponse) {
    try {
      sendResponse({
        ok: true,
        data: await scanTradeListings()
      });
    } catch (error) {
      sendResponse({
        ok: false,
        error: error && error.message ? error.message : "Failed to scan trade listings."
      });
    }
  }

  async function scanTradeListings() {
    const support = getTradeSupportState();
    if (!support.supported) {
      return {
        supported: false,
        totalListings: 0,
        uniqueSellerCount: 0,
        duplicateSellerCount: 0,
        duplicateListingCount: 0,
        sellers: [],
        message: support.message,
        loader: getAutoLoadSnapshot()
      };
    }

    const priceContext = await ensurePriceContext();
    const listings = collectListingEntries(priceContext);
    const groups = new Map();

    listings.forEach((listing) => {
      let group = groups.get(listing.accountKey);

      if (!group) {
        group = {
          accountKey: listing.accountKey,
          accountName: listing.accountName,
          displayName: listing.displayName,
          secondaryName: listing.secondaryName,
          totalCount: 0,
          pricedCount: 0,
          unpricedCount: 0,
          firstIndex: listing.index,
          firstRowId: listing.rowId,
          currencyBuckets: new Map()
        };
        groups.set(listing.accountKey, group);
      }

      group.totalCount += listing.quantity;
      group.firstIndex = Math.min(group.firstIndex, listing.index);

      if (!group.firstRowId && listing.rowId) {
        group.firstRowId = listing.rowId;
      }

      if (!group.displayName && listing.displayName) {
        group.displayName = listing.displayName;
      }

      if (!group.secondaryName && listing.secondaryName) {
        group.secondaryName = listing.secondaryName;
      }

      if (Number.isFinite(listing.priceAmount) && listing.currencyKey) {
        group.pricedCount += listing.quantity;

        let bucket = group.currencyBuckets.get(listing.currencyKey);
        if (!bucket) {
          bucket = {
            currencyKey: listing.currencyKey,
            currencyLabel: listing.currencyLabel,
            count: 0,
            sum: 0,
            min: listing.priceAmount,
            max: listing.priceAmount,
            cheapestRowId: listing.rowId,
            cheapestIndex: listing.index
          };
          group.currencyBuckets.set(listing.currencyKey, bucket);
        }

        bucket.count += listing.quantity;
        bucket.sum += listing.priceAmount * listing.quantity;

        if (listing.priceAmount < bucket.min || (listing.priceAmount === bucket.min && listing.index < bucket.cheapestIndex)) {
          bucket.min = listing.priceAmount;
          bucket.cheapestRowId = listing.rowId;
          bucket.cheapestIndex = listing.index;
        }

        bucket.max = Math.max(bucket.max, listing.priceAmount);
      } else {
        group.unpricedCount += listing.quantity;
      }
    });

    const sellers = Array.from(groups.values())
      .map(finalizeSellerGroup)
      .filter((seller) => seller.totalCount > 1)
      .sort(compareSellerGroups);

    return {
      supported: true,
      totalListings: listings.reduce((total, listing) => total + listing.quantity, 0),
      uniqueSellerCount: groups.size,
      duplicateSellerCount: sellers.length,
      duplicateListingCount: sellers.reduce((total, seller) => total + seller.totalCount, 0),
      sellers,
      pricing: {
        league: priceContext.league,
        ready: Boolean(priceContext.chaosRates),
        error: priceContext.error
      },
      message: listings.length === 0
        ? "No loaded item listings were found. Run a search or load more results."
        : "",
      loader: getAutoLoadSnapshot()
    };
  }

  function collectListingEntries(priceContext) {
    const rows = collectListingRows();
    const parsedRows = rows
      .map((row, index) => parseListingRow(row, index, priceContext))
      .filter(Boolean);

    const hiddenCountsByHash = collectHiddenSiblingCounts();

    return parsedRows.map((listing) => {
      let quantity = 1;

      if (!listing.isGroupedHidden && listing.groupedExtraCount > 0) {
        const knownHiddenCount = listing.regroupHash ? (hiddenCountsByHash.get(listing.regroupHash) || 0) : 0;
        quantity += Math.max(0, listing.groupedExtraCount - knownHiddenCount);
      }

      return {
        ...listing,
        quantity
      };
    });
  }

  function collectListingRows() {
    return collectAllResultRows().filter((row) => {
      if (!(row instanceof HTMLElement)) {
        return false;
      }

      if (row.classList.contains("exchange")) {
        return false;
      }

      if (row.classList.contains("gone") || row.classList.contains("error")) {
        return false;
      }

      if (row.querySelector(".error")) {
        return false;
      }

      return true;
    });
  }

  function collectAllResultRows() {
    return Array.from(document.querySelectorAll("#trade .resultset .row[data-id]")).filter((row) => {
      return row instanceof HTMLElement && !row.classList.contains("exchange");
    });
  }

  function collectHiddenSiblingCounts() {
    const counts = new Map();

    collectAllResultRows().forEach((row) => {
      const regroupHash = row.getAttribute("bt-regroup-hash") || "";
      const isHiddenSibling = row.getAttribute("bt-regroup-state") === "hidden";

      if (!regroupHash || !isHiddenSibling) {
        return;
      }

      counts.set(regroupHash, (counts.get(regroupHash) || 0) + 1);
    });

    return counts;
  }

  function parseListingRow(row, index, priceContext) {
    const sellerInfo = extractSellerInfo(row);
    if (!sellerInfo.accountName) {
      return null;
    }

    const priceInfo = extractPriceInfo(row, priceContext);

    return {
      index,
      rowId: row.getAttribute("data-id") || "",
      regroupHash: row.getAttribute("bt-regroup-hash") || "",
      isGroupedHidden: row.getAttribute("bt-regroup-state") === "hidden",
      groupedExtraCount: extractGroupedExtraCount(row),
      accountKey: sellerInfo.accountName.trim().toLowerCase(),
      accountName: sellerInfo.accountName,
      displayName: sellerInfo.displayName,
      secondaryName: sellerInfo.secondaryName,
      priceAmount: priceInfo.amount,
      currencyKey: priceInfo.currencyKey,
      currencyLabel: priceInfo.currencyLabel
    };
  }

  function extractSellerInfo(row) {
    const accountLink = row.querySelector(".details [data-field='indexed'] .profile-link a, .details .info .profile-link a");
    const accountName = normalizeText(accountLink && accountLink.textContent);

    const characterNameContainer = row.querySelector(".details .character-name");
    const characterLink = characterNameContainer ? characterNameContainer.querySelector("a") : null;
    const characterName = normalizeText(characterLink && characterLink.textContent);
    const characterLabel = normalizeText(characterNameContainer && characterNameContainer.textContent);
    const hasIgnLabel = /^ign:/i.test(characterLabel);

    return {
      accountName: accountName || characterName || "",
      displayName: hasIgnLabel && characterName ? characterName : accountName || characterName || "",
      secondaryName: hasIgnLabel && characterName && accountName && characterName !== accountName ? accountName : ""
    };
  }

  function extractPriceInfo(row, priceContext) {
    const priceField = row.querySelector(".details [data-field='price']");
    if (!priceField || priceField.querySelector(".price-label.no-price")) {
      return {
        amount: null,
        currencyKey: "",
        currencyLabel: ""
      };
    }

    const amount = extractPriceAmount(priceField);
    const currencySlug = extractPriceCurrencySlug(priceField);
    const convertedChaosAmount = convertPriceToChaos(amount, currencySlug, priceContext);
    const chaosEquivalentAmount = extractChaosEquivalent(row);

    if (Number.isFinite(convertedChaosAmount)) {
      return {
        amount: convertedChaosAmount,
        currencyKey: "chaos",
        currencyLabel: "chaos"
      };
    }

    if (Number.isFinite(chaosEquivalentAmount)) {
      return {
        amount: chaosEquivalentAmount,
        currencyKey: "chaos",
        currencyLabel: "chaos"
      };
    }

    return {
      amount: null,
      currencyKey: "",
      currencyLabel: ""
    };
  }

  function extractPriceCurrencySlug(priceField) {
    const currencyTextNode = priceField.querySelector(".currency-text");
    if (!currencyTextNode) {
      return "";
    }

    const currencyIcon = currencyTextNode.querySelector("img");
    const currencyName = normalizeText(currencyTextNode.textContent) || normalizeText(currencyIcon && (currencyIcon.getAttribute("title") || currencyIcon.getAttribute("alt")));
    return normalizeCurrencySlug(slugifyCurrencyName(currencyName));
  }

  function convertPriceToChaos(amount, currencySlug, priceContext) {
    if (!Number.isFinite(amount) || !currencySlug) {
      return null;
    }

    if (currencySlug === CHAOS_CURRENCY_SLUG) {
      return amount;
    }

    if (!priceContext || !priceContext.chaosRates) {
      return null;
    }

    const chaosRatio = resolveChaosRatio(currencySlug, priceContext.chaosRates);
    if (!Number.isFinite(chaosRatio)) {
      return null;
    }

    return amount * chaosRatio;
  }

  function extractPriceAmount(priceField) {
    const children = Array.from(priceField.children);
    const amountNode = children.find((child) => {
      if (!(child instanceof HTMLElement)) {
        return false;
      }

      if (child.tagName !== "SPAN") {
        return false;
      }

      if (child.classList.contains("price-label") || child.classList.contains("currency-text")) {
        return false;
      }

      const text = normalizeText(child.textContent);
      return /^-?\d[\d\s,.]*$/.test(text);
    });

    if (amountNode) {
      return parseNumber(amountNode.textContent);
    }

    const rawText = normalizeText(priceField.textContent);
    const amountMatch = rawText.match(/-?\d[\d\s,.]*/);
    return amountMatch ? parseNumber(amountMatch[0]) : null;
  }

  function extractChaosEquivalent(row) {
    const equivalentNode = row.querySelector(".bt-equivalent-pricings.s-equivalent, .bt-equivalent-pricing.s-equivalent, .details .s-equivalent, .details [class*='s-equivalent']");
    let equivalentAmount = extractEquivalentChaosAmount(equivalentNode && equivalentNode.textContent);

    if (!Number.isFinite(equivalentAmount)) {
      const priceContainer = row.querySelector(".details .price");
      equivalentAmount = extractEquivalentChaosAmount(priceContainer && priceContainer.textContent);
    }

    if (!Number.isFinite(equivalentAmount)) {
      equivalentAmount = extractChaosAmountNearIcon(row);
    }

    if (!Number.isFinite(equivalentAmount)) {
      return null;
    }

    const fractionNode = row.querySelector(".bt-equivalent-pricings.s-chaos-fraction, .bt-equivalent-pricing.s-chaos-fraction, .details .s-chaos-fraction");
    const fractionAmount = extractDecimalFraction(fractionNode && fractionNode.textContent);

    return equivalentAmount + fractionAmount;
  }

  function extractEquivalentChaosAmount(value, allowLooseMatch = false) {
    if (typeof value !== "string") {
      return null;
    }

    const normalized = normalizeText(value);
    if (!normalized) {
      return null;
    }

    const equalsMatch = normalized.match(/[=≈]\s*([0-9][0-9\s,.]*)/);
    if (equalsMatch) {
      return parseNumber(equalsMatch[1]);
    }

    const chaosMatch = normalized.match(/([0-9][0-9\s,.]*)\s*(?:x|×)?\s*chaos\b/i);
    if (chaosMatch) {
      return parseNumber(chaosMatch[1]);
    }

    return allowLooseMatch ? extractFirstNumberFromText(normalized) : null;
  }

  function extractChaosAmountNearIcon(row) {
    const icons = Array.from(row.querySelectorAll(".details .price img[alt='chaos'], .details .price img[title='chaos']"));

    for (const icon of icons) {
      if (!(icon instanceof HTMLElement)) {
        continue;
      }

      if (icon.closest(".currency-text")) {
        continue;
      }

      const container = icon.closest("span, div");
      const amount = extractEquivalentChaosAmount(container && container.textContent, true);
      if (Number.isFinite(amount)) {
        return amount;
      }
    }

    return null;
  }

  function extractGroupedExtraCount(row) {
    const button = row.querySelector(".bt-group-button");
    if (!button) {
      return 0;
    }

    const dataCount = Number.parseInt(button.getAttribute("data-count") || "", 10);
    if (Number.isFinite(dataCount) && dataCount > 0) {
      return dataCount;
    }

    const textMatch = normalizeText(button.textContent).match(/\d+/);
    return textMatch ? Number.parseInt(textMatch[0], 10) : 0;
  }

  function finalizeSellerGroup(group) {
    const currencyBuckets = Array.from(group.currencyBuckets.values())
      .map((bucket) => ({
        currencyKey: bucket.currencyKey,
        currencyLabel: bucket.currencyLabel,
        count: bucket.count,
        average: bucket.sum / bucket.count,
        min: bucket.min,
        max: bucket.max,
        cheapestRowId: bucket.cheapestRowId,
        cheapestIndex: bucket.cheapestIndex
      }))
      .sort(compareCurrencyBuckets);

    const primaryBucket = currencyBuckets[0] || null;

    return {
      accountName: group.accountName,
      displayName: group.displayName || group.accountName,
      secondaryName: group.secondaryName || "",
      totalCount: group.totalCount,
      pricedCount: group.pricedCount,
      unpricedCount: group.unpricedCount,
      isVisited: visitedSellerKeys.has(group.accountKey),
      hasMixedCurrencies: currencyBuckets.length > 1,
      primaryRowId: primaryBucket && primaryBucket.cheapestRowId ? primaryBucket.cheapestRowId : group.firstRowId || "",
      currencyBuckets
    };
  }

  function compareSellerGroups(left, right) {
    return (right.totalCount - left.totalCount)
      || compareCurrencyBuckets(left.currencyBuckets[0], right.currencyBuckets[0])
      || left.displayName.localeCompare(right.displayName);
  }

  function compareCurrencyBuckets(left, right) {
    if (!left && !right) {
      return 0;
    }

    if (!left) {
      return 1;
    }

    if (!right) {
      return -1;
    }

    return (right.count - left.count)
      || (left.min - right.min)
      || left.currencyLabel.localeCompare(right.currencyLabel);
  }

  function focusListing(rowId) {
    if (!rowId) {
      return {
        ok: false,
        error: "The target listing id is missing."
      };
    }

    const row = findListingRow(rowId);
    if (!row) {
      return {
        ok: false,
        error: "The target listing is no longer present in the loaded results."
      };
    }

    ensureHighlightStyle();
    row.scrollIntoView({
      behavior: "smooth",
      block: "center",
      inline: "nearest"
    });

    row.classList.remove(HIGHLIGHT_CLASS);
    void row.offsetWidth;
    row.classList.add(HIGHLIGHT_CLASS);

    if (highlightTimeoutId) {
      window.clearTimeout(highlightTimeoutId);
    }

    highlightTimeoutId = window.setTimeout(() => {
      row.classList.remove(HIGHLIGHT_CLASS);
    }, 2200);

    markSellerVisited(row);
    const travelResult = triggerTravelToHideout(row);

    return {
      ok: true,
      didTravel: travelResult.didTravel,
      message: travelResult.message
    };
  }

  function markSellerVisited(row) {
    if (!(row instanceof HTMLElement)) {
      return;
    }

    const sellerInfo = extractSellerInfo(row);
    const accountKey = sellerInfo.accountName ? sellerInfo.accountName.trim().toLowerCase() : "";
    if (accountKey) {
      visitedSellerKeys.add(accountKey);
    }
  }

  function triggerTravelToHideout(row) {
    if (!(row instanceof HTMLElement)) {
      return {
        didTravel: false,
        message: ""
      };
    }

    const travelButton = row.querySelector(".btns .direct-btn, .btn-group .direct-btn");
    if (!(travelButton instanceof HTMLElement) || travelButton.disabled) {
      return {
        didTravel: false,
        message: "Travel to Hideout is not available for the selected listing."
      };
    }

    activateElement(travelButton);

    return {
      didTravel: true,
      message: "Triggered Travel to Hideout for the cheapest listing."
    };
  }

  function toggleAutoLoad() {
    const support = getTradeSupportState();
    if (!support.supported) {
      return {
        ok: false,
        error: support.message
      };
    }

    if (autoLoadState.active) {
      autoLoadState.stopRequested = true;
      autoLoadState.status = "stopped";
      autoLoadState.message = "Stopping auto load after the current cycle...";
      autoLoadState.updatedAt = Date.now();
      return {
        ok: true,
        data: getAutoLoadSnapshot()
      };
    }

    startAutoLoad();

    return {
      ok: true,
      data: getAutoLoadSnapshot()
    };
  }

  function startAutoLoad() {
    autoLoadState.active = true;
    autoLoadState.stopRequested = false;
    autoLoadState.status = "loading";
    autoLoadState.message = "Starting auto load...";
    autoLoadState.cycle = 0;
    autoLoadState.loadedRows = countLoadedRowsForProgress();
    autoLoadState.updatedAt = Date.now();

    void runAutoLoadLoop();
  }

  async function runAutoLoadLoop() {
    let stalledCycles = 0;

    try {
      while (autoLoadState.active && !autoLoadState.stopRequested) {
        autoLoadState.cycle += 1;

        const beforeRows = countLoadedRowsForProgress();
        if (beforeRows >= MAX_AUTO_LOAD_ROWS) {
          finishAutoLoad("done", `Auto load finished at the page limit of ${MAX_AUTO_LOAD_ROWS} rows.`);
          return;
        }

        autoLoadState.loadedRows = beforeRows;
        autoLoadState.message = `Loading more results... ${beforeRows} rows loaded.`;
        autoLoadState.updatedAt = Date.now();

        await advanceResultsPage();

        const afterRows = countLoadedRowsForProgress();
        const hasMore = hasMoreResults();

        autoLoadState.loadedRows = afterRows;
        autoLoadState.updatedAt = Date.now();

        if (afterRows >= MAX_AUTO_LOAD_ROWS) {
          finishAutoLoad("done", `Auto load finished at the page limit of ${MAX_AUTO_LOAD_ROWS} rows.`);
          return;
        }

        if (afterRows > beforeRows) {
          stalledCycles = 0;
          autoLoadState.message = `Loaded ${afterRows} rows from the page.`;
          continue;
        }

        stalledCycles += 1;

        if (hasMore && stalledCycles >= 2) {
          autoLoadState.message = `Waiting for more results... ${afterRows} rows loaded.`;
          autoLoadState.updatedAt = Date.now();
          await nudgeViewport();
          continue;
        }

        if (!hasMore && stalledCycles >= 3) {
          finishAutoLoad("done", `Auto load finished. ${afterRows} rows are loaded in the page.`);
          return;
        }

        if (stalledCycles >= 6) {
          finishAutoLoad("error", `Auto load stalled after ${afterRows} rows. Try scrolling once and run it again.`);
          return;
        }
      }

      if (autoLoadState.stopRequested) {
        finishAutoLoad("stopped", `Auto load stopped at ${countLoadedRowsForProgress()} rows.`);
      }
    } catch (error) {
      finishAutoLoad("error", error && error.message ? error.message : "Auto load failed.");
    }
  }

  async function advanceResultsPage() {
    scrollToResultsBottom();
    await wait(450);

    const loadMoreButton = findLoadMoreButton(false);
    if (loadMoreButton) {
      loadMoreButton.scrollIntoView({
        behavior: "auto",
        block: "center",
        inline: "nearest"
      });
      await wait(200);
      activateElement(loadMoreButton);
      await wait(800);
    }

    scrollToResultsBottom();
    await wait(700);
  }

  async function nudgeViewport() {
    window.scrollTo({
      top: 0,
      behavior: "auto"
    });
    await wait(250);
    scrollToResultsBottom();
    await wait(450);
  }

  function scrollToResultsBottom() {
    const controlsRow = document.querySelector("#trade .resultset .row.controls");
    if (controlsRow instanceof HTMLElement) {
      controlsRow.scrollIntoView({
        behavior: "auto",
        block: "end",
        inline: "nearest"
      });
      return;
    }

    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: "auto"
    });
  }

  function scrollToPageTop() {
    window.scrollTo({
      top: 0,
      behavior: "auto"
    });
  }

  function activateElement(element) {
    if (!(element instanceof HTMLElement)) {
      return;
    }

    ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach((eventName) => {
      element.dispatchEvent(new MouseEvent(eventName, {
        bubbles: true,
        cancelable: true,
        view: window
      }));
    });
    element.click();
  }

  function countLoadedRowsForProgress() {
    return collectListingRows().length;
  }

  function hasMoreResults() {
    return Boolean(findLoadMoreButton(true));
  }

  function findLoadMoreButton(includeDisabled) {
    return document.querySelector(includeDisabled
      ? "#trade .resultset .row.controls .load-more-btn"
      : "#trade .resultset .row.controls .load-more-btn:not([disabled])");
  }

  function finishAutoLoad(status, message) {
    autoLoadState.active = false;
    autoLoadState.stopRequested = false;
    autoLoadState.status = status;
    autoLoadState.message = message;
    autoLoadState.loadedRows = countLoadedRowsForProgress();
    autoLoadState.updatedAt = Date.now();

    if (status === "done") {
      scrollToPageTop();
    }
  }

  function getAutoLoadSnapshot() {
    return {
      active: autoLoadState.active,
      status: autoLoadState.status,
      message: autoLoadState.message,
      cycle: autoLoadState.cycle,
      loadedRows: autoLoadState.loadedRows,
      updatedAt: autoLoadState.updatedAt
    };
  }

  function createInitialAutoLoadState() {
    return {
      active: false,
      stopRequested: false,
      status: "idle",
      message: "",
      cycle: 0,
      loadedRows: 0,
      updatedAt: 0
    };
  }

  function createInitialPriceContextState() {
    return {
      league: "",
      chaosRates: null,
      expiresAt: 0,
      retryAt: 0,
      error: "",
      pendingRequest: null
    };
  }

  async function ensurePriceContext() {
    const league = detectTradeLeague();
    const now = Date.now();

    if (!league) {
      return {
        league: "",
        chaosRates: null,
        error: "Trade league was not detected."
      };
    }

    if (priceContextState.league === league && priceContextState.chaosRates && priceContextState.expiresAt > now) {
      return {
        league,
        chaosRates: priceContextState.chaosRates,
        error: ""
      };
    }

    if (priceContextState.league === league && priceContextState.pendingRequest) {
      return priceContextState.pendingRequest;
    }

    if (priceContextState.league === league && priceContextState.retryAt > now) {
      return {
        league,
        chaosRates: null,
        error: priceContextState.error
      };
    }

    priceContextState.league = league;
    priceContextState.pendingRequest = fetchChaosRatesForLeague(league)
      .then((chaosRates) => {
        priceContextState.chaosRates = chaosRates;
        priceContextState.expiresAt = Date.now() + RATE_CACHE_TTL_MS;
        priceContextState.retryAt = 0;
        priceContextState.error = "";
        return {
          league,
          chaosRates,
          error: ""
        };
      })
      .catch((error) => {
        priceContextState.chaosRates = null;
        priceContextState.expiresAt = 0;
        priceContextState.retryAt = Date.now() + RATE_ERROR_TTL_MS;
        priceContextState.error = error && error.message ? error.message : "Failed to fetch currency rates.";
        return {
          league,
          chaosRates: null,
          error: priceContextState.error
        };
      })
      .finally(() => {
        priceContextState.pendingRequest = null;
      });

    return priceContextState.pendingRequest;
  }

  function fetchChaosRatesForLeague(league) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        type: "FETCH_CHAOS_RATES",
        league
      }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        if (!response || !response.ok || !response.data) {
          reject(new Error(response && response.error ? response.error : "Failed to fetch chaos rates."));
          return;
        }

        resolve(response.data);
      });
    });
  }

  function detectTradeLeague() {
    const pathnameMatch = window.location.pathname.match(/^\/trade\/(?:search|exchange)\/([^/]+)/i);
    if (pathnameMatch && pathnameMatch[1]) {
      return decodeURIComponent(pathnameMatch[1]);
    }

    return "";
  }

  function getTradeSupportState() {
    const tradeRoot = document.getElementById("trade");
    if (!tradeRoot) {
      return {
        supported: false,
        message: "The current page does not look like Path of Exile Trade."
      };
    }

    if (window.location.pathname.includes("/trade/exchange/")) {
      return {
        supported: false,
        message: "Bulk exchange results are not supported yet. Open an item search results page."
      };
    }

    return {
      supported: true,
      message: ""
    };
  }

  function findListingRow(rowId) {
    return Array.from(document.querySelectorAll("#trade .resultset .row[data-id]")).find((row) => row.getAttribute("data-id") === rowId) || null;
  }

  function ensureHighlightStyle() {
    if (document.getElementById(HIGHLIGHT_STYLE_ID)) {
      return;
    }

    const style = document.createElement("style");
    style.id = HIGHLIGHT_STYLE_ID;
    style.textContent = `
      #trade .resultset .row.${HIGHLIGHT_CLASS} {
        position: relative;
        outline: 2px solid #b08b57;
        outline-offset: 2px;
        box-shadow: 0 0 0 3px rgba(176, 139, 87, 0.22), 0 0 34px rgba(176, 139, 87, 0.28);
        transition: box-shadow 0.25s ease, outline-color 0.25s ease;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function wait(durationMs) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, durationMs);
    });
  }

  function normalizeText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function slugifyCurrencyName(value) {
    return typeof value === "string"
      ? value.toLowerCase().replace(/ /g, "-").replace(/[^-\w]/g, "")
      : "";
  }

  function normalizeCurrencySlug(currencySlug) {
    if (!currencySlug) {
      return "";
    }

    const aliasMap = {
      chaos: CHAOS_CURRENCY_SLUG,
      divine: "divine-orb",
      exalted: "exalted-orb"
    };

    return aliasMap[currencySlug] || currencySlug;
  }

  function resolveChaosRatio(currencySlug, chaosRates) {
    if (!chaosRates || !currencySlug) {
      return null;
    }

    if (Number.isFinite(chaosRates[currencySlug])) {
      return chaosRates[currencySlug];
    }

    const orbSlug = `${currencySlug}-orb`;
    if (Number.isFinite(chaosRates[orbSlug])) {
      return chaosRates[orbSlug];
    }

    return null;
  }

  function extractFirstNumberFromText(value) {
    if (typeof value !== "string") {
      return null;
    }

    const match = normalizeText(value).match(/-?\d[\d\s,.]*/);
    return match ? parseNumber(match[0]) : null;
  }

  function extractDecimalFraction(value) {
    if (typeof value !== "string") {
      return 0;
    }

    const normalized = normalizeText(value);
    if (!normalized) {
      return 0;
    }

    const decimalMatch = normalized.match(/[.,]\d+/);
    if (decimalMatch) {
      const parsed = Number.parseFloat(`0${decimalMatch[0].replace(",", ".")}`);
      return Number.isFinite(parsed) ? parsed : 0;
    }

    return 0;
  }

  function parseNumber(value) {
    if (typeof value !== "string") {
      return null;
    }

    const normalized = value.replace(/\s+/g, "").replace(/,/g, "");
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }
})();
