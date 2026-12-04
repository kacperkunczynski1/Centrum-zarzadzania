/*
 * Wartość live portfela na podstawie aktualnych cen z CoinGecko.
 *
 * Czyste funkcje: nie dotykają strony (DOM), pamięci ani konektora,
 * dlatego można je testować osobno (patrz testy.html).
 * Korzysta z zaokrąglania kwot z rsps-calc.js – wczytaj go wcześniej.
 * Używane przez index.html jako globalny obiekt LiveCalc.
 *
 * Model:
 *   RSPS – ilość coina = wpisana obecna wartość / cena w chwili wpisania;
 *          wartość live = ilość × aktualna cena. CASH zawsze = wpisana wartość.
 *   SDCA – każda alokacja to zakup BTC: kupione BTC = kwota / cena BTC z dnia alokacji;
 *          wartość live = kupione BTC × aktualna cena BTC + niezainwestowana gotówka z budżetu.
 */
(function (root) {
  'use strict';

  const Rsps = typeof module === 'object' && module.exports ? require('./rsps-calc.js') : root.RspsCalc;

  /** Ticker z aplikacji -> id coina w CoinGecko (sprawdzone w CoinGecko 23.11.2026). */
  const COINGECKO_IDS = {
    BTC: 'bitcoin',
    ETH: 'ethereum',
    SOL: 'solana',
    LINK: 'chainlink',
    BNB: 'binancecoin',
    HYPE: 'hyperliquid',
    SUI: 'sui',
    DOGE: 'dogecoin',
    PAXG: 'pax-gold',
    NEAR: 'near',
    ZRO: 'layerzero',
    XMR: 'monero',
    OP: 'optimism',
    ICP: 'internet-computer',
    ARB: 'arbitrum',
    SHIB: 'shiba-inu',
    DASH: 'dash',
    ALGO: 'algorand',
    FIL: 'filecoin',
    INJ: 'injective-protocol',
    XRP: 'ripple',
    ENA: 'ethena',
    ZEC: 'zcash',
    WLD: 'worldcoin-wld',
    PUMP: 'pump-fun',
    PEPE: 'pepe',
    UNI: 'uniswap',
  };

  const SDCA_COIN_ID = 'bitcoin'; // wszystkie alokacje SDCA to zakupy BTC
  const MAX_IDS_PER_CALL = 20;    // limit narzędzia get-coin-markets

  function isPositive(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  function isAmount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  /** Id CoinGecko dla tickera albo null (np. CASH nie ma ceny – to dolary). */
  function idFor(ticker) {
    return COINGECKO_IDS[String(ticker).toUpperCase()] || null;
  }

  /** Dzieli listę na kawałki (np. id po 20 na jedno zapytanie). */
  function chunk(list, size = MAX_IDS_PER_CALL) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  /**
   * Odczyt odpowiedzi get-coin-markets: { coins: [{ id, currentPrice, ... }] } -> { [id]: cena }.
   * Pomija wpisy bez poprawnej, dodatniej ceny.
   */
  function parseMarkets(payload) {
    const prices = {};
    const coins = payload && Array.isArray(payload.coins) ? payload.coins : [];
    coins.forEach((coin) => {
      if (coin && typeof coin.id === 'string' && isPositive(coin.currentPrice)) prices[coin.id] = coin.currentPrice;
    });
    return prices;
  }

  /** Odczyt odpowiedzi get-coin-history: { price } -> cena albo null. */
  function parseHistoryPrice(payload) {
    return payload && isPositive(payload.price) ? payload.price : null;
  }

  /** Ilość coina z wartości w $ i ceny. null, gdy nie da się policzyć. */
  function quantityFromValue(value, price) {
    if (!isPositive(value) || !isPositive(price)) return null;
    return value / price;
  }

  /** Wartość live = ilość × cena, zaokrąglona do centów. null bez danych. */
  function liveValue(quantity, price) {
    if (!isAmount(quantity) || !isPositive(price)) return null;
    return Rsps.roundMoney(quantity * price);
  }

  /**
   * Czy zapamiętaną ilość trzeba policzyć od nowa: brak ilości albo zmieniła się
   * wpisana obecna wartość (np. po zakupie lub sprzedaży).
   */
  function needsQuantity(current, holding) {
    if (!isPositive(current)) return false;
    return !holding || !isPositive(holding.qty) || holding.basis !== current;
  }

  /**
   * Wartość live pozycji RSPS.
   * items: [{ name, current, holding }] – holding = { qty, basis } (zapamiętana ilość) albo null.
   * prices: { [idCoinGecko]: cena }.
   * Zwraca { rows: { [name]: { live, qty, source } }, total, liveCount }.
   *   source: 'cash' (CASH), 'live' (ilość × cena), 'entered' (brak ceny – wpisana wartość), 'none'.
   */
  function rspsLive(items, prices) {
    const rows = {};
    let totalCents = 0;
    let liveCount = 0;

    items.forEach(({ name, current, holding }) => {
      const id = idFor(name);
      const price = id ? prices[id] : null;
      let row;

      if (!id) {
        row = isAmount(current) ? { live: current, qty: null, source: 'cash' } : { live: null, qty: null, source: 'none' };
      } else if (holding && isPositive(holding.qty) && holding.basis === current && isPositive(price)) {
        row = { live: liveValue(holding.qty, price), qty: holding.qty, source: 'live' };
        liveCount += 1;
      } else if (isAmount(current)) {
        row = { live: current, qty: null, source: 'entered' };
      } else {
        row = { live: null, qty: null, source: 'none' };
      }

      rows[name] = row;
      if (row.live !== null) totalCents += Math.round(Rsps.roundMoney(row.live) * 100);
    });

    return { rows, total: totalCents / 100, liveCount };
  }

  /**
   * Wartość live SDCA (alokacje w BTC).
   * allocations: [{ amount, btc? }] – btc = kupiona ilość BTC (brak = jeszcze nieprzeliczona).
   * Zwraca { btc, holdings, invested, cash, total, pending, priced }:
   *   holdings – kupione BTC × cena (alokacje bez btc liczone po kwocie zakupu),
   *   cash     – niezainwestowana część budżetu (nie mniej niż 0),
   *   pending  – ile alokacji czeka na cenę zakupu BTC.
   */
  function sdcaLive(allocations, btcPrice, budget) {
    let btc = 0;
    let holdingsCents = 0;
    let investedCents = 0;
    let pending = 0;
    let priced = 0;
    const hasPrice = isPositive(btcPrice);

    (Array.isArray(allocations) ? allocations : []).forEach((entry) => {
      if (!entry || !isPositive(entry.amount)) return;
      investedCents += Math.round(Rsps.roundMoney(entry.amount) * 100);
      if (isPositive(entry.btc) && hasPrice) {
        btc += entry.btc;
        holdingsCents += Math.round(liveValue(entry.btc, btcPrice) * 100);
        priced += 1;
      } else {
        if (isPositive(entry.btc)) btc += entry.btc;
        else pending += 1;
        holdingsCents += Math.round(Rsps.roundMoney(entry.amount) * 100);
      }
    });

    const budgetCents = isAmount(budget) ? Math.round(Rsps.roundMoney(budget) * 100) : null;
    const cashCents = budgetCents === null ? 0 : Math.max(0, budgetCents - investedCents);

    return {
      btc,
      holdings: holdingsCents / 100,
      invested: investedCents / 100,
      cash: cashCents / 100,
      total: (holdingsCents + cashCents) / 100,
      pending,
      priced,
    };
  }

  /** Zmiana live względem kwoty zakupu: { change, changePercent } (procent null przy 0). */
  function gain(value, cost) {
    if (!isAmount(value) || !isAmount(cost)) return null;
    const change = (Math.round(value * 100) - Math.round(cost * 100)) / 100 || 0;
    return { change, changePercent: cost > 0 ? Math.round((change / cost) * 10000) / 100 || 0 : null };
  }

  const LiveCalc = {
    COINGECKO_IDS,
    SDCA_COIN_ID,
    MAX_IDS_PER_CALL,
    idFor,
    chunk,
    parseMarkets,
    parseHistoryPrice,
    quantityFromValue,
    liveValue,
    needsQuantity,
    rspsLive,
    sdcaLive,
    gain,
  };

  if (typeof module === 'object' && module.exports) module.exports = LiveCalc; // Node (opcjonalnie)
  else root.LiveCalc = LiveCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
