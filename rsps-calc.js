/*
 * Obliczenia rozdysponowania portfela RSPS.
 *
 * Czyste funkcje: nie dotykają strony (DOM) ani pamięci przeglądarki,
 * dlatego można je testować osobno (patrz testy.html).
 * Używane przez index.html jako globalny obiekt RspsCalc.
 */
(function (root) {
  'use strict';

  const PERCENT_MIN = 0;
  const PERCENT_MAX = 100;
  const FULL_ALLOCATION = 100;
  const SIGNALS = ['long', 'short']; // dozwolone sygnały pozycji
  const PERCENT_PRECISION = 1e6; // sumę procentów zaokrąglamy do 6 miejsc, by uniknąć błędów typu 0,1 + 0,2

  /** Czy wartość jest poprawnym procentem z zakresu 0–100. */
  function isValidPercent(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= PERCENT_MIN && value <= PERCENT_MAX;
  }

  /** Zwraca 'long' lub 'short', a dla każdej innej wartości null (brak sygnału). */
  function normalizeSignal(value) {
    return SIGNALS.includes(value) ? value : null;
  }

  /* ---------- Wklejanie sygnałów z tekstu ---------- */

  const SIGNAL_WORDS = { LONG: 'long', SHORT: 'short' };
  const TICKER_SUFFIXES = ['USDT', 'USDC', 'USD']; // np. BTCUSDT, BTCUSDT.P, BTCUSDTPERP -> BTC

  /** Dopasowuje słowo z tekstu (wielkie litery) do nazwy pozycji lub zwraca null. */
  function matchName(token, namesByUpper) {
    if (namesByUpper.has(token)) return namesByUpper.get(token);
    const withoutPerp = token.replace(/PERP$/, '');
    for (const suffix of TICKER_SUFFIXES) {
      if (withoutPerp.endsWith(suffix)) {
        const base = withoutPerp.slice(0, -suffix.length);
        if (namesByUpper.has(base)) return namesByUpper.get(base);
      }
    }
    return null;
  }

  // słowo albo procent ze znakiem % (np. 25%, 10,5 %, -5%)
  const TOKEN_PATTERN = /(-?\d+(?:[.,]\d+)?)\s*%|[A-Z0-9]+/g;

  /**
   * Odczytuje sygnały LONG / SHORT oraz udziały procentowe z wklejonego tekstu.
   * Obsługiwane zapisy (wielkość liter bez znaczenia):
   *   "BTC LONG 25%", "ETH: short 10,5%", "25% SOL LONG", "CASH 15%", "BTCUSDT LONG"
   *   "LONG: BTC, ETH", "BTC ETH LONG"   (kilka pozycji w linii)
   *   "LONG" w osobnej linii               (nagłówek: dotyczy kolejnych linii bez sygnału)
   * Procent musi mieć znak % – liczby bez niego (np. ceny) są pomijane.
   * Procent należy do pozycji tuż przed nim, a gdy jej brak (lub ma już procent) – do następnej.
   * Zwraca:
   *   signals         – [{ name, signal }] w kolejności z listy names
   *   percents        – [{ name, percent }] w kolejności z listy names
   *   skipped         – pozycje bez sygnału (np. CASH), którym podano sygnał
   *   conflicts       – pozycje z różnymi wartościami (użyto ostatniej)
   *   unmatched       – linie, których nie udało się (w całości) odczytać
   *   invalidPercents – procenty spoza zakresu 0–100, np. ["BTC 150%"]
   *   mentioned       – wszystkie pozycje, które pojawiły się w tekście (nawet w linii z błędem)
   */
  function parseSignalText(text, { names, withoutSignal = [] }) {
    const namesByUpper = new Map(names.map((name) => [name.toUpperCase(), name]));
    const noSignal = new Set(withoutSignal.map((name) => name.toUpperCase()));
    const signals = new Map();
    const percents = new Map();
    const skipped = new Set();
    const conflicts = new Set();
    const unmatched = [];
    const invalidPercents = [];
    const mentioned = new Set();
    let headerSignal = null;

    function setSignal(name, signal) {
      if (noSignal.has(name.toUpperCase())) {
        skipped.add(name);
        return;
      }
      if (signals.has(name) && signals.get(name) !== signal) conflicts.add(name);
      signals.set(name, signal);
    }

    function setPercent(name, { percent, raw }) {
      if (!isValidPercent(percent)) {
        invalidPercents.push(`${name} ${raw}`);
        return;
      }
      if (percents.has(name) && percents.get(name) !== percent) conflicts.add(name);
      percents.set(name, percent);
    }

    String(text ?? '').split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;

      const tokens = [];
      for (const match of line.toUpperCase().matchAll(TOKEN_PATTERN)) {
        if (match[1] !== undefined) {
          tokens.push({ percent: Number(match[1].replace(',', '.')), raw: match[0].replace(/\s+/g, '') });
        } else if (SIGNAL_WORDS[match[0]]) {
          tokens.push({ signal: SIGNAL_WORDS[match[0]] });
        } else {
          const name = matchName(match[0], namesByUpper);
          if (name) mentioned.add(name);
          tokens.push(name ? { name } : { other: true });
        }
      }

      const known = tokens.filter((t) => !t.other);
      const lineNames = known.filter((t) => t.name);
      const lineSignals = known.filter((t) => t.signal);

      if (lineNames.length === 0) {
        // nagłówek to linia z samym słowem LONG / SHORT (np. "LONG:")
        if (tokens.length === 1 && lineSignals.length === 1) headerSignal = lineSignals[0].signal;
        else unmatched.push(line);
        return;
      }

      // 1. Procenty
      const withPercent = new Set();
      let lastName = null;
      let pendingPercent = null;
      known.forEach((t) => {
        if (t.name) {
          if (pendingPercent) {
            setPercent(t.name, pendingPercent);
            withPercent.add(t.name);
            pendingPercent = null;
          }
          lastName = t.name;
        } else if (t.percent !== undefined) {
          if (lastName && !withPercent.has(lastName)) {
            setPercent(lastName, t);
            withPercent.add(lastName);
          } else {
            pendingPercent = t;
          }
        }
      });

      // 2. Sygnały
      const withSignal = new Set();
      if (lineSignals.length === 0) {
        if (headerSignal) {
          lineNames.forEach((t) => {
            setSignal(t.name, headerSignal);
            withSignal.add(t.name);
          });
        }
      } else {
        const ordered = known.filter((t) => t.name || t.signal);
        const signalFirst = Boolean(ordered[0].signal); // "LONG: BTC" zamiast "BTC LONG"
        let pending = [];
        let current = null;
        ordered.forEach((t) => {
          if (t.signal && signalFirst) {
            current = t.signal;
          } else if (t.signal) {
            pending.forEach((name) => {
              setSignal(name, t.signal);
              withSignal.add(name);
            });
            pending = [];
          } else if (signalFirst) {
            setSignal(t.name, current);
            withSignal.add(t.name);
          } else {
            pending.push(t.name);
          }
        });
      }

      // Linia jest odczytana, gdy każda nazwa dostała sygnał lub procent i nie został wolny procent
      const complete = pendingPercent === null
        && lineNames.every((t) => withSignal.has(t.name) || withPercent.has(t.name));
      if (!complete) unmatched.push(line);
    });

    const inOrder = (map, field) => names.filter((name) => map.has(name))
      .map((name) => ({ name, [field]: map.get(name) }));

    return {
      signals: inOrder(signals, 'signal'),
      percents: inOrder(percents, 'percent'),
      skipped: [...skipped],
      conflicts: [...conflicts],
      unmatched,
      invalidPercents,
      mentioned: names.filter((name) => mentioned.has(name)),
    };
  }

  /**
   * Pozycje do zamknięcia po wklejeniu: miały sygnał, a we wklejonym tekście w ogóle ich nie ma.
   * Ich udział spada do 0% (rotacja = sprzedaż całej pozycji), a sygnał jest usuwany.
   * previous – [{ name, signal }] obecne sygnały, parsed – wynik parseSignalText.
   */
  function findClosedPositions(previous, parsed) {
    const mentioned = new Set(parsed.mentioned);
    return previous
      .filter(({ name, signal }) => normalizeSignal(signal) !== null && !mentioned.has(name))
      .map(({ name }) => name);
  }

  /** Czy wartość jest poprawną, nieujemną kwotą. */
  function isValidAmount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  /**
   * Zaokrągla kwotę do centów (połówki od zera), np. 1.005 -> 1.01.
   * Zapis wykładniczy omija błędy liczb zmiennoprzecinkowych.
   */
  function roundMoney(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const sign = value < 0 ? -1 : 1;
    const rounded = Number(`${Math.round(Number(`${Math.abs(value)}e2`))}e-2`);
    return sign * rounded || 0; // "|| 0" zamienia -0 na 0
  }

  function roundPercent(value) {
    return Math.round(value * PERCENT_PRECISION) / PERCENT_PRECISION || 0;
  }

  /**
   * Dopełnienie do 100% – druga część podziału portfela (np. RSPS 70 -> SDCA 30, 66,67 -> 33,33).
   * null dla wartości spoza 0–100.
   */
  function complementPercent(value) {
    if (!isValidPercent(value)) return null;
    return roundPercent(FULL_ALLOCATION - value);
  }

  /**
   * Dzieli łączną wartość portfela między RSPS i SDCA według podanych procentów.
   * Kwoty są w centach (2 miejsca po przecinku). SDCA dostaje resztę (łączna − RSPS),
   * więc RSPS + SDCA zawsze równa się łącznej wartości co do grosza.
   * Zwraca:
   *   { rsps, sdca }             – dla poprawnej kwoty (także 0)
   *   { rsps: null, sdca: null } – dla pustej kwoty (null)
   *   null                       – dla niepoprawnych danych (tekst, NaN, kwota ujemna,
   *                                procenty spoza 0–100 lub niesumujące się do 100)
   */
  function splitPortfolio(total, rspsPercent, sdcaPercent) {
    if (total === null || total === undefined) return { rsps: null, sdca: null };
    if (!isValidAmount(total) || !isValidPercent(rspsPercent) || !isValidPercent(sdcaPercent)) return null;
    if (roundPercent(rspsPercent + sdcaPercent) !== FULL_ALLOCATION) return null;

    // Liczymy w całych groszach (liczby całkowite), żeby uniknąć błędów typu 0,035 -> 0,034999…
    const totalCents = Math.round(roundMoney(total) * 100);
    const rspsCents = Math.round(Number(`${totalCents * rspsPercent}e-2`)); // połówki grosza w górę
    const sdcaCents = totalCents - rspsCents;
    return { rsps: rspsCents / 100, sdca: sdcaCents / 100 };
  }

  /**
   * Zamienia tekst z pola na procent.
   * Zwraca { ok: true, value } lub { ok: false, error }. Puste pole = { ok: true, value: null }.
   */
  function parsePercent(text) {
    const cleaned = String(text ?? '').replace(/\s/g, '').replace(/%$/, '');

    if (cleaned === '') return { ok: true, value: null };
    if (cleaned.startsWith('-')) return { ok: false, error: 'Procent nie może być ujemny.' };
    if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(cleaned)) {
      return { ok: false, error: 'Wpisz liczbę od 0 do 100, np. 12,5.' };
    }

    const value = Number(cleaned.replace(',', '.'));
    if (!isValidPercent(value)) {
      return { ok: false, error: 'Procent musi mieścić się w zakresie od 0 do 100.' };
    }
    return { ok: true, value };
  }

  /**
   * Kwota docelowa pozycji = procent × wartość RSPS.
   * Zwraca null, gdy brakuje danych lub są niepoprawne.
   */
  function targetAmount(base, percent) {
    if (!isValidAmount(base) || !isValidPercent(percent)) return null;
    return roundMoney((base * percent) / 100);
  }

  /**
   * Rotacja: o ile kwota docelowa różni się od obecnej wartości pozycji.
   * Puste pole obecnej wartości = 0 (pozycja jeszcze nie kupiona).
   * Zwraca { action: 'buy' | 'sell' | 'hold', amount, diff } albo null bez kwoty docelowej.
   */
  function rotation(target, current) {
    if (!isValidAmount(target)) return null;
    const held = isValidAmount(current) ? current : 0;
    const diff = roundMoney(target - held);

    if (diff > 0) return { action: 'buy', amount: diff, diff };
    if (diff < 0) return { action: 'sell', amount: -diff, diff };
    return { action: 'hold', amount: 0, diff: 0 };
  }

  /**
   * Podsumowanie wpisanych procentów.
   * status: 'complete' (=100), 'under' (<100), 'over' (>100), 'empty' (nic nie wpisano).
   * Puste i niepoprawne wartości są pomijane.
   */
  function summarizePercents(percents) {
    const entered = percents.filter(isValidPercent);
    const total = roundPercent(entered.reduce((sum, value) => sum + value, 0));
    const gap = roundPercent(FULL_ALLOCATION - total);

    let status;
    if (entered.length === 0) status = 'empty';
    else if (gap === 0) status = 'complete';
    else status = gap > 0 ? 'under' : 'over';

    return {
      total,
      entered: entered.length,
      status,
      missing: Math.max(gap, 0),
      excess: Math.max(-gap, 0),
    };
  }

  /**
   * Pełne obliczenie rozdysponowania.
   * Wejście: { base: wartość RSPS, items: [{ id, percent, current }] }
   * Wyjście: { base, rows: [{ id, percent, current, target, rotation }], summary }
   */
  function computeAllocation({ base, items }) {
    const baseValue = isValidAmount(base) ? base : null;

    const rows = items.map(({ id, percent, current }) => {
      const target = baseValue === null ? null : targetAmount(baseValue, percent);
      return {
        id,
        percent: isValidPercent(percent) ? percent : null,
        current: isValidAmount(current) ? current : null,
        target,
        rotation: rotation(target, current),
      };
    });

    return {
      base: baseValue,
      rows,
      summary: summarizePercents(items.map((item) => item.percent)),
    };
  }

  const RspsCalc = {
    PERCENT_MIN,
    PERCENT_MAX,
    SIGNALS,
    normalizeSignal,
    parseSignalText,
    findClosedPositions,
    isValidPercent,
    isValidAmount,
    roundMoney,
    splitPortfolio,
    complementPercent,
    parsePercent,
    targetAmount,
    rotation,
    summarizePercents,
    computeAllocation,
  };

  if (typeof module === 'object' && module.exports) module.exports = RspsCalc; // Node (opcjonalnie)
  else root.RspsCalc = RspsCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
