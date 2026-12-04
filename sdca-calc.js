/*
 * Obliczenia alokacji SDCA.
 *
 * Czyste funkcje: nie dotykają strony (DOM) ani pamięci przeglądarki,
 * dlatego można je testować osobno (patrz testy.html).
 * Korzysta z zaokrąglania kwot z rsps-calc.js – wczytaj go wcześniej.
 * Używane przez index.html jako globalny obiekt SdcaCalc.
 *
 * Alokacja to obiekt: { id, date: 'RRRR-MM-DD', amount, percent?, remainingBefore?, createdAt?, updatedAt? }
 * (`remainingBefore` to budżet pozostały w chwili dodania – podstawa procentu, zapamiętana na stałe).
 * (`percent` to procent pozostałego budżetu wpisany przy dodawaniu; starsze wpisy mogą mieć
 *  też pole `place` z poprzedniej wersji – jest ignorowane).
 */
(function (root) {
  'use strict';

  const Rsps = typeof module === 'object' && module.exports ? require('./rsps-calc.js') : root.RspsCalc;

  const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

  /** Czy tekst to istniejąca data w formacie RRRR-MM-DD (np. odrzuca 2026-02-30). */
  function isValidDate(text) {
    const match = DATE_PATTERN.exec(String(text ?? ''));
    if (!match) return false;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  /** Kwota alokacji musi być liczbą większą od zera. */
  function isValidAllocationAmount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  /**
   * Odczytuje „% alokacji” z pola: liczba większa od 0 i najwyżej 100 (przecinek lub kropka).
   * Zwraca { ok: true, value } lub { ok: false, error }.
   */
  function parseAllocationPercent(text) {
    const result = Rsps.parsePercent(text);
    if (!result.ok) return result;
    if (result.value === null) return { ok: false, error: 'Wpisz procent alokacji.' };
    if (result.value === 0) return { ok: false, error: 'Procent musi być większy od zera.' };
    return result;
  }

  /**
   * Kwota do kupienia = procent × pozostały budżet, zaokrąglona do centów (połówki w górę).
   * null, gdy nie ma z czego liczyć (brak budżetu, budżet wyczerpany) albo procent jest niepoprawny.
   */
  function amountFromRemaining(remaining, percent) {
    if (!Rsps.isValidAmount(remaining) || remaining <= 0) return null;
    if (!Rsps.isValidPercent(percent) || percent === 0) return null;
    const remainingCents = Math.round(Rsps.roundMoney(remaining) * 100);
    const amountCents = Math.round(Number(`${remainingCents * percent}e-2`));
    return amountCents > 0 ? amountCents / 100 : null;
  }

  /**
   * Procent pozostałego budżetu, jaki stanowi kwota – gdy alokację podano kwotą, a nie procentem.
   * Zaokrąglony do 0,01. null, gdy nie ma pozostałego budżetu (brak, 0 lub mniej) albo kwota jest niepoprawna.
   */
  function percentFromAmount(amount, remaining) {
    if (!isValidAllocationAmount(amount) || !Rsps.isValidAmount(remaining) || remaining <= 0) return null;
    return Rsps.roundMoney((Rsps.roundMoney(amount) / Rsps.roundMoney(remaining)) * 100);
  }

  /**
   * Budżet pozostały PRZED alokacją z podaną datą: budżet − suma alokacji wcześniejszych
   * (wcześniejsza data albo ta sama data i wcześniej dodana). Kolejność jak w computeRemainingShares.
   * excludeId pomija edytowaną alokację. Zwraca kwotę (może być ≤ 0) albo null bez budżetu.
   */
  function remainingBefore(allocations, budget, { date, createdAt = new Date().toISOString(), excludeId = null }) {
    if (!Rsps.isValidAmount(budget)) return null;
    const earlierCents = normalizeAllocations(allocations)
      .filter((entry) => entry.id !== excludeId)
      .filter((entry) => entry.date < date
        || (entry.date === date && String(entry.createdAt ?? '') < String(createdAt)))
      .reduce((sum, entry) => sum + Math.round(Rsps.roundMoney(entry.amount) * 100), 0);
    return (Math.round(Rsps.roundMoney(budget) * 100) - earlierCents) / 100 || 0;
  }

  /**
   * Sprawdza alokację przed zapisem. `amount` to kwota wyliczona z procentu (lub null).
   * Zwraca { ok: true, value: { date, amount } } lub { ok: false, errors: { date?, amount? } }.
   */
  function validateAllocation({ date, amount }) {
    const errors = {};
    if (!isValidDate(date)) errors.date = 'Wybierz poprawną datę.';
    if (amount === null || amount === undefined) errors.amount = 'Brak kwoty alokacji.';
    else if (!isValidAllocationAmount(amount)) errors.amount = 'Kwota musi być większa od zera.';

    if (Object.keys(errors).length > 0) return { ok: false, errors };
    return { ok: true, value: { date, amount: Rsps.roundMoney(amount) } };
  }

  /** Zostawia tylko poprawne alokacje (ochrona przed uszkodzonymi danymi z pamięci). */
  function normalizeAllocations(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((entry) => entry
      && typeof entry === 'object'
      && typeof entry.id === 'string'
      && isValidDate(entry.date)
      && isValidAllocationAmount(entry.amount));
  }

  /**
   * Procent, jaki kwota stanowi względem podstawy (zaokrąglony do 0,01).
   * null, gdy podstawy brak albo wynosi 0 (dzielenie przez zero).
   */
  function allocationPercent(amount, base) {
    if (!Rsps.isValidAmount(base) || base === 0 || !Rsps.isValidAmount(amount)) return null;
    return Rsps.roundMoney((amount / base) * 100);
  }

  /**
   * Podsumowanie alokacji względem budżetu.
   *   invested    – suma alokacji (liczona w groszach)
   *   remaining   – budżet − suma (ujemna = przekroczony budżet); null bez budżetu
   *   overBudget  – czy suma przekracza budżet
   *   usedPercent – jaki procent budżetu zainwestowano; null bez budżetu lub przy budżecie 0
   */
  function summarizeAllocations(allocations, budget) {
    const valid = normalizeAllocations(allocations);
    const investedCents = valid.reduce((sum, entry) => sum + Math.round(Rsps.roundMoney(entry.amount) * 100), 0);
    const invested = investedCents / 100;
    const hasBudget = Rsps.isValidAmount(budget);
    const remaining = hasBudget
      ? (Math.round(Rsps.roundMoney(budget) * 100) - investedCents) / 100 || 0
      : null;

    return {
      count: valid.length,
      invested,
      budget: hasBudget ? budget : null,
      remaining,
      overBudget: remaining !== null && remaining < 0,
      usedPercent: allocationPercent(invested, budget),
    };
  }

  /** Najnowsze na górze: według daty alokacji, a przy tej samej dacie – według czasu dodania. */
  function sortAllocations(allocations) {
    return normalizeAllocations(allocations).slice().sort((a, b) => b.date.localeCompare(a.date)
      || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  }

  /**
   * Procent każdej alokacji liczony od budżetu POZOSTAŁEGO przed nią (nie od całego budżetu).
   * Alokacje są brane chronologicznie (data, a przy tej samej dacie – czas dodania):
   *   pierwsza: kwota / budżet,
   *   kolejna:  kwota / (budżet − suma wcześniejszych alokacji), itd.
   * Zwraca { [id]: { remainingBefore, percent } }:
   *   remainingBefore – budżet pozostały przed tą alokacją (null bez budżetu)
   *   percent         – null bez budżetu albo gdy przed alokacją nic już nie zostało (≤ 0)
   */
  function computeRemainingShares(allocations, budget) {
    const chronological = sortAllocations(allocations).reverse();
    let remainingCents = Rsps.isValidAmount(budget) ? Math.round(Rsps.roundMoney(budget) * 100) : null;
    const shares = {};

    chronological.forEach((entry) => {
      if (remainingCents === null) {
        shares[entry.id] = { remainingBefore: null, percent: null };
        return;
      }
      const amountCents = Math.round(Rsps.roundMoney(entry.amount) * 100);
      shares[entry.id] = {
        remainingBefore: remainingCents / 100 || 0,
        percent: remainingCents > 0 ? Rsps.roundMoney((amountCents / remainingCents) * 100) : null,
      };
      remainingCents -= amountCents;
    });

    return shares;
  }

  /**
   * Procent i podstawa zapamiętane w chwili dodania alokacji – nie zmieniają się,
   * gdy później zmieni się łączna wartość portfela (a więc budżet SDCA).
   * Starsze wpisy bez zapisanej podstawy: podstawa = kwota / procent × 100.
   * Zwraca { percent, remainingBefore } albo null, gdy alokacja nie ma zapisanego procentu.
   */
  function allocationSnapshot(entry) {
    if (!entry || !Rsps.isValidPercent(entry.percent) || entry.percent === 0) return null;
    const remainingBefore = Rsps.isValidAmount(entry.remainingBefore) && entry.remainingBefore > 0
      ? entry.remainingBefore
      : Rsps.roundMoney((entry.amount * 100) / entry.percent);
    return { percent: entry.percent, remainingBefore };
  }

  /**
   * Procent i podstawa każdej alokacji do wyświetlenia: zapamiętane w chwili dodania;
   * tylko dla wpisów bez zapisanego procentu – liczone od obecnego budżetu (computeRemainingShares).
   * Zwraca { [id]: { remainingBefore, percent } }.
   */
  function resolveShares(allocations, budget) {
    const computed = computeRemainingShares(allocations, budget);
    const shares = {};
    normalizeAllocations(allocations).forEach((entry) => {
      shares[entry.id] = allocationSnapshot(entry) || computed[entry.id];
    });
    return shares;
  }

  /** Dodaje alokację albo podmienia istniejącą o tym samym id. Zwraca NOWĄ listę. */
  function upsertAllocation(allocations, entry) {
    const list = normalizeAllocations(allocations);
    const exists = list.some((item) => item.id === entry.id);
    return exists ? list.map((item) => (item.id === entry.id ? entry : item)) : [...list, entry];
  }

  /** Usuwa alokację o podanym id. Zwraca NOWĄ listę. */
  function removeAllocation(allocations, id) {
    return normalizeAllocations(allocations).filter((item) => item.id !== id);
  }

  const SdcaCalc = {
    isValidDate,
    parseAllocationPercent,
    amountFromRemaining,
    percentFromAmount,
    remainingBefore,
    validateAllocation,
    normalizeAllocations,
    allocationPercent,
    summarizeAllocations,
    sortAllocations,
    computeRemainingShares,
    allocationSnapshot,
    resolveShares,
    upsertAllocation,
    removeAllocation,
  };

  if (typeof module === 'object' && module.exports) module.exports = SdcaCalc; // Node (opcjonalnie)
  else root.SdcaCalc = SdcaCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
