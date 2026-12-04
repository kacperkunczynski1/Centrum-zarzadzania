/*
 * Historia wartości portfela i obliczenia do wykresu „Wyniki portfela”.
 *
 * Czyste funkcje: nie dotykają strony (DOM) ani pamięci przeglądarki,
 * dlatego można je testować osobno (patrz testy.html).
 * Używane przez index.html jako globalny obiekt PerformanceCalc.
 *
 * Punkt historii: { date: 'RRRR-MM-DD', total, rsps, sdca } – jeden na dzień
 * (zapisywana jest ostatnia wartość z danego dnia).
 */
(function (root) {
  'use strict';

  const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const SERIES = ['total', 'rsps', 'sdca'];

  /** Zakresy czasu wykresu: liczba dni wstecz od dziś (null = cała historia). */
  const RANGES = {
    '7d': 7,
    '1m': 30,
    '3m': 90,
    '1y': 365,
    all: null,
  };

  function isAmount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  function isAmountOrNull(value) {
    return value === null || value === undefined || isAmount(value);
  }

  /** Data 'RRRR-MM-DD' jako liczba milisekund (UTC) – do osi czasu. */
  function dateToTime(date) {
    return Date.parse(`${date}T00:00:00Z`);
  }

  /** Zostawia tylko poprawne punkty, posortowane po dacie, jeden na dzień. */
  function normalizeHistory(value) {
    if (!Array.isArray(value)) return [];
    const byDate = new Map();
    value.forEach((point) => {
      if (!point || typeof point !== 'object') return;
      if (!DATE_PATTERN.test(String(point.date)) || Number.isNaN(dateToTime(point.date))) return;
      if (!isAmount(point.total) || !isAmountOrNull(point.rsps) || !isAmountOrNull(point.sdca)) return;
      byDate.set(point.date, {
        date: point.date,
        total: point.total,
        rsps: isAmount(point.rsps) ? point.rsps : null,
        sdca: isAmount(point.sdca) ? point.sdca : null,
      });
    });
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Dopisuje lub nadpisuje punkt z danego dnia.
   * Zwraca { history, changed } – changed = false, gdy nic się nie zmieniło
   * (wtedy nie trzeba niczego zapisywać). Pusta łączna wartość nie tworzy punktu.
   */
  function recordSnapshot(history, { date, total, rsps = null, sdca = null }) {
    const list = normalizeHistory(history);
    if (!DATE_PATTERN.test(String(date)) || !isAmount(total)) return { history: list, changed: false };

    const point = {
      date,
      total,
      rsps: isAmount(rsps) ? rsps : null,
      sdca: isAmount(sdca) ? sdca : null,
    };
    const existing = list.find((item) => item.date === date);
    if (existing && SERIES.every((key) => existing[key] === point[key])) {
      return { history: list, changed: false };
    }
    const next = list.filter((item) => item.date !== date);
    next.push(point);
    next.sort((a, b) => a.date.localeCompare(b.date));
    return { history: next, changed: true };
  }

  /** Punkty z wybranego zakresu (np. '1m' = ostatnie 30 dni do `today` włącznie). */
  function filterByRange(history, rangeId, today) {
    const list = normalizeHistory(history);
    const days = RANGES[rangeId];
    if (days === null || days === undefined || !DATE_PATTERN.test(String(today))) return list;
    const from = dateToTime(today) - days * DAY_MS;
    return list.filter((point) => dateToTime(point.date) >= from);
  }

  /** Punkty jednej serii ('total' | 'rsps' | 'sdca') – bez dni, w których jej brakuje. */
  function seriesPoints(points, series) {
    return points
      .filter((point) => isAmount(point[series]))
      .map((point) => ({ date: point.date, time: dateToTime(point.date), value: point[series] }));
  }

  /**
   * Zmiana w okresie: od pierwszego do ostatniego punktu.
   * changePercent = null, gdy pierwsza wartość wynosi 0 (dzielenie przez zero).
   * null, gdy brak punktów.
   */
  function summarizeChange(points) {
    if (!points.length) return null;
    const first = points[0].value;
    const last = points[points.length - 1].value;
    const changeCents = Math.round(last * 100) - Math.round(first * 100);
    return {
      first,
      last,
      change: changeCents / 100 || 0,
      changePercent: first > 0 ? Math.round(((last - first) / first) * 10000) / 100 || 0 : null,
      firstDate: points[0].date,
      lastDate: points[points.length - 1].date,
    };
  }

  /**
   * „Ładne” podziałki osi Y obejmujące [min, max], np. 0 / 5000 / 10 000 / 15 000.
   * Gdy wszystkie wartości są równe, robi zakres wokół nich.
   */
  function niceTicks(min, max, count = 4) {
    let low = Math.min(min, max);
    let high = Math.max(min, max);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return [0, 1];
    if (low === high) {
      const pad = Math.abs(low) * 0.05 || 1;
      low -= pad;
      high += pad;
    }
    const rawStep = (high - low) / count;
    const magnitude = 10 ** Math.floor(Math.log10(rawStep));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rawStep);
    const start = Math.floor(low / step) * step;
    const end = Math.ceil(high / step) * step;
    const ticks = [];
    for (let value = start; value <= end + step / 2; value += step) {
      ticks.push(Math.round(value * 1e6) / 1e6);
    }
    return ticks.map((tick) => (Math.max(0, tick) === 0 ? 0 : tick)).filter((tick, i, all) => all.indexOf(tick) === i);
  }

  const PerformanceCalc = {
    RANGES,
    dateToTime,
    normalizeHistory,
    recordSnapshot,
    filterByRange,
    seriesPoints,
    summarizeChange,
    niceTicks,
  };

  if (typeof module === 'object' && module.exports) module.exports = PerformanceCalc; // Node (opcjonalnie)
  else root.PerformanceCalc = PerformanceCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
