# PoE Trade Multi Listings

Chrome extension for Path of Exile Trade that helps you spot sellers with multiple listings, compare all their prices in chaos, and jump straight to the cheapest lot from the popup.

The goal is simple: make repetitive buying on the official trade site faster and cleaner when the same seller posts several similar lots.

## Overview

![PoE Trade Multi Listings UI](docs/screenshots/Screenshot_1.png)

The screenshot above shows the main popup workflow:

- the status card at the top shows whether the scan is ready and what the extension is doing right now
- the summary cards show how many listings are loaded on the page, how many unique sellers were found, and how many sellers/lots are duplicates
- the seller list only shows sellers with more than one lot
- the `xN` badge on the right shows how many lots that seller has
- prices are normalized to chaos, so different trade currencies can still be compared in one scale
- clicking a seller card jumps to that seller's cheapest listing on the trade page
- after the jump, the extension tries to trigger `Travel to Hideout` for that cheapest listing
- sellers you already clicked are marked as `Visited`, so it is easier to track who you already contacted or bought from

## Features

- Scans the currently loaded Path of Exile Trade item-search results page
- Groups listings by seller/account
- Counts duplicate listings, including `similar results`
- Converts prices to chaos using `poe.ninja` rates for the current league
- Shows per-seller pricing stats based on the loaded lots
- Jumps to the cheapest listing when you click a seller in the popup
- Tries to trigger `Travel to Hideout` on that cheapest listing
- Marks clicked sellers as `Visited`
- Supports `Load All` for automatic result loading

## Why It Is Useful

The official trade page is not great at answering questions like:

- which seller has several copies of the same item
- who is actually cheapest after converting everything into chaos
- which sellers you already checked

This extension gives you that seller-first view without leaving the trade page.

## Installation

No build step is required.

1. Download or clone this repository.
2. Open `chrome://extensions/`.
3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select the project folder.
6. Open a PoE Trade results page.
7. Refresh that trade tab once after enabling the extension so the content script attaches properly.

## How To Use

1. Open an item-search results page on the official PoE Trade site.
2. Open the extension popup.
3. Click `Refresh` if you want to rescan the currently loaded page state.
4. Click `Load All` if you want the extension to keep loading more rows automatically.
5. Click any seller card in the popup to jump to that seller's cheapest listing and try `Travel to Hideout`.

## Important Notes And Limits

- PoE Trade only exposes up to 100 loaded results on a single item-search results page. Because of that, `Load All` stops at 100 rows.
- This extension currently targets item-search results pages, not bulk exchange pages.
- Prices are normalized to chaos with `poe.ninja` for the current league.
- The current league is detected from the trade page URL, so the rates match the actual loaded results page instead of a temporarily opened dropdown state.
- `Visited` state is kept for the current loaded trade page session. Reloading the results page clears it.
- Unavailable listings such as `Item no longer available` are ignored.
- `similar results` are counted, so seller totals are closer to what the trade page really represents.
- Does not support PoE2 Trade yet.

## Privacy / Network Use

The extension works on official Path of Exile Trade pages and fetches currency ratios from `poe.ninja` to normalize prices.

It does not use its own backend.

## Project Structure

```text
.
|-- assets/
|   `-- images/
|-- docs/
|   `-- screenshots/
|-- icons/
|-- background.js
|-- content.js
|-- manifest.json
|-- popup.css
|-- popup.html
`-- popup.js
```

## Disclaimer

This is an unofficial community tool and is not affiliated with Grinding Gear Games.
