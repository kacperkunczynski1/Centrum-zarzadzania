/*
 * Budżet miesięczny (zakładka „Budżet”): dochody, wydatki, oszczędności, rozliczenia cykliczne.
 *
 * Czyste funkcje: nie dotykają strony (DOM) ani pamięci przeglądarki,
 * dlatego można je testować osobno (patrz testy.html).
 * Używane przez index.html jako globalny obiekt BudgetCalc.
 *
 * Wpis (dochód / wydatek / oszczędność): { id, amount, description, date: 'RRRR-MM-DD', createdAt, updatedAt? }
 * Rozliczenie cykliczne:        { id, name, amount, frequency, nextDate: 'RRRR-MM-DD', firstDate?, createdAt, updatedAt? }
 *   firstDate – pierwsza płatność liczona w budżecie (data następnej płatności z chwili dodania);
 *               dzięki niej przesunięcie „następnej płatności” po opłaceniu nie kasuje wcześniejszych miesięcy.
 * Kwoty w złotych, liczone w groszach (bez błędów ułamków).
 */
(function (root) {
  'use strict';

  const TEXT_MAX_LENGTH = 120;
  const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Częstotliwości rozliczeń cyklicznych: co ile dni albo co ile miesięcy. */
  const FREQUENCIES = {
    weekly: { label: 'Co tydzień', days: 7 },
    biweekly: { label: 'Co 2 tygodnie', days: 14 },
    monthly: { label: 'Co miesiąc', months: 1 },
    quarterly: { label: 'Co kwartał', months: 3 },
    yearly: { label: 'Co rok', months: 12 },
  };

  function pad(number) {
    return String(number).padStart(2, '0');
  }

  /** Czy tekst to istniejąca data RRRR-MM-DD (odrzuca np. 2026-02-30). */
  function isValidDate(text) {
    const match = DATE_PATTERN.exec(String(text ?? ''));
    if (!match) return false;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  function isPositiveAmount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  function cents(value) {
    return Math.round(value * 100);
  }

  function round2(value) {
    return Math.round(value * 100) / 100 || 0;
  }

  function utc(date) {
    return Date.parse(`${date}T00:00:00Z`);
  }

  function isoFromUtc(time) {
    const d = new Date(time);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  }

  function cleanText(text) {
    return String(text ?? '').trim().replace(/\s+/g, ' ');
  }

  function amountError(amount) {
    if (amount === null || amount === undefined) return 'Wpisz kwotę.';
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return 'Wpisz poprawną kwotę.';
    if (amount <= 0) return 'Kwota musi być większa od zera.';
    return null;
  }

  /* ---------- Wpisy: dochody, wydatki i oszczędności ---------- */

  /**
   * Sprawdza wpis. `amount` – liczba odczytana z pola (lub null), `textLabel` – jak nazwać brakujący opis.
   * Zwraca { ok: true, value: { amount, description, date } } lub { ok: false, errors: { amount?, description?, date? } }.
   */
  function validateEntry({ amount, description, date }, textLabel = 'opis') {
    const errors = {};
    const text = cleanText(description);
    const amountProblem = amountError(amount);
    if (amountProblem) errors.amount = amountProblem;
    if (!text) errors.description = `Wpisz ${textLabel}.`;
    else if (text.length > TEXT_MAX_LENGTH) errors.description = `Najwyżej ${TEXT_MAX_LENGTH} znaków.`;
    if (!String(date ?? '').trim()) errors.date = 'Wybierz datę.';
    else if (!isValidDate(date)) errors.date = 'Wybierz poprawną datę.';
    if (Object.keys(errors).length) return { ok: false, errors };
    return { ok: true, value: { amount: round2(amount), description: text, date } };
  }

  /** Zostawia tylko poprawne wpisy (ochrona przed uszkodzonymi danymi). */
  function normalizeEntries(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string'
      && isPositiveAmount(entry.amount) && typeof entry.description === 'string' && isValidDate(entry.date));
  }

  /** Wpisy z danego miesiąca (month: 0–11), najnowsze na górze. */
  function entriesInMonth(entries, year, month) {
    const prefix = `${year}-${pad(month + 1)}-`;
    return normalizeEntries(entries)
      .filter((entry) => entry.date.startsWith(prefix))
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  }

  /** Suma kwot (w groszach, bez błędów ułamków). */
  function sumAmounts(entries) {
    return entries.reduce((sum, entry) => sum + cents(entry.amount), 0) / 100;
  }

  /* ---------- Rozliczenia cykliczne ---------- */

  /** Sprawdza rozliczenie cykliczne. Zwraca { ok, value } lub { ok: false, errors }. */
  function validateRecurring({ name, amount, frequency, nextDate }) {
    const errors = {};
    const text = cleanText(name);
    if (!text) errors.name = 'Wpisz nazwę.';
    else if (text.length > TEXT_MAX_LENGTH) errors.name = `Najwyżej ${TEXT_MAX_LENGTH} znaków.`;
    const amountProblem = amountError(amount);
    if (amountProblem) errors.amount = amountProblem;
    if (!FREQUENCIES[frequency]) errors.frequency = 'Wybierz częstotliwość.';
    if (!String(nextDate ?? '').trim()) errors.nextDate = 'Wybierz datę następnej płatności.';
    else if (!isValidDate(nextDate)) errors.nextDate = 'Wybierz poprawną datę.';
    if (Object.keys(errors).length) return { ok: false, errors };
    return { ok: true, value: { name: text, amount: round2(amount), frequency, nextDate } };
  }

  function normalizeRecurring(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item && typeof item === 'object' && typeof item.id === 'string'
      && typeof item.name === 'string' && item.name.trim() !== '' && isPositiveAmount(item.amount)
      && FREQUENCIES[item.frequency] && isValidDate(item.nextDate));
  }

  /** Od tej daty liczymy płatności: pierwsza płatność (firstDate), a bez niej – data następnej płatności. */
  function firstPaymentOf(item) {
    return isValidDate(item.firstDate) && item.firstDate < item.nextDate ? item.firstDate : item.nextDate;
  }

  /**
   * Daty płatności rozliczenia w danym miesiącu (month: 0–11) według stałego harmonogramu
   * (data następnej płatności + częstotliwość), nie wcześniej niż pierwsza płatność (`from`).
   * Płatność np. 31. dnia w krótszym miesiącu wypada w jego ostatnim dniu.
   */
  function recurringOccurrences(item, year, month, from = firstPaymentOf(item)) {
    const freq = FREQUENCIES[item.frequency];
    if (!freq || !isValidDate(item.nextDate)) return [];

    const [y0, m0, d0] = item.nextDate.split('-').map(Number);
    if (freq.months) {
      const diff = year * 12 + month - (y0 * 12 + (m0 - 1));
      if (((diff % freq.months) + freq.months) % freq.months !== 0) return [];
      const date = `${year}-${pad(month + 1)}-${pad(Math.min(d0, daysInMonth(year, month)))}`;
      return from && date < from ? [] : [date];
    }

    const step = freq.days * DAY_MS;
    const start = utc(item.nextDate);
    const monthStart = Date.UTC(year, month, 1);
    const monthEnd = Date.UTC(year, month, daysInMonth(year, month));
    const dates = [];
    for (let t = start + Math.ceil((monthStart - start) / step) * step; t <= monthEnd; t += step) dates.push(isoFromUtc(t));
    return from ? dates.filter((date) => date >= from) : dates;
  }

  /** Najbliższa płatność w dniu `today` lub później (wg harmonogramu – data zapisana mogła już minąć). */
  function nextOccurrence(item, today) {
    const freq = FREQUENCIES[item.frequency];
    if (!freq || !isValidDate(item.nextDate) || !isValidDate(today)) return null;
    if (item.nextDate >= today) return item.nextDate;
    if (freq.days) {
      const step = freq.days * DAY_MS;
      const start = utc(item.nextDate);
      return isoFromUtc(start + Math.ceil((utc(today) - start) / step) * step);
    }
    let [year, month] = today.split('-').map(Number);
    month -= 1;
    for (let i = 0; i <= freq.months; i += 1) {
      const found = recurringOccurrences(item, year, month, null).find((date) => date >= today);
      if (found) return found;
      month += 1;
      if (month === 12) { month = 0; year += 1; }
    }
    return null;
  }

  /* ---------- Podsumowanie miesiąca ---------- */

  /**
   * Podsumowanie miesiąca (month: 0–11).
   *   income / expenses / saved / recurring – sumy w zł; recurringCount – liczba płatności cyklicznych w miesiącu;
   *   left        – co zostaje: dochody − wydatki − oszczędności − rozliczenia cykliczne (może być ujemne);
   *   savingsRate – % dochodów odłożony (null bez dochodów);
   *   goalProgress – % miesięcznego celu oszczędności (null bez celu).
   */
  function monthlySummary({ incomes, expenses, savings, recurring, goal }, year, month) {
    const incomeEntries = entriesInMonth(incomes, year, month);
    const expenseEntries = entriesInMonth(expenses, year, month);
    const savingEntries = entriesInMonth(savings, year, month);
    let recurringCents = 0;
    let recurringCount = 0;
    normalizeRecurring(recurring).forEach((item) => {
      const dates = recurringOccurrences(item, year, month);
      recurringCount += dates.length;
      recurringCents += cents(item.amount) * dates.length;
    });

    const incomeCents = cents(sumAmounts(incomeEntries));
    const expenseCents = cents(sumAmounts(expenseEntries));
    const savedCents = cents(sumAmounts(savingEntries));
    const hasGoal = isPositiveAmount(goal);
    return {
      income: incomeCents / 100,
      expenses: expenseCents / 100,
      saved: savedCents / 100,
      recurring: recurringCents / 100,
      recurringCount,
      left: (incomeCents - expenseCents - savedCents - recurringCents) / 100 || 0,
      savingsRate: incomeCents > 0 ? round2((savedCents / incomeCents) * 100) : null,
      goal: hasGoal ? goal : null,
      goalProgress: hasGoal ? round2((savedCents / cents(goal)) * 100) : null,
    };
  }

  /* ---------- Zmiany list (zwracają NOWĄ listę) ---------- */

  function upsertById(list, item) {
    const items = Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && typeof x.id === 'string') : [];
    return items.some((x) => x.id === item.id) ? items.map((x) => (x.id === item.id ? item : x)) : [...items, item];
  }

  function removeById(list, id) {
    return (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && x.id !== id);
  }

  const BudgetCalc = {
    TEXT_MAX_LENGTH,
    FREQUENCIES,
    isValidDate,
    validateEntry,
    normalizeEntries,
    entriesInMonth,
    sumAmounts,
    validateRecurring,
    normalizeRecurring,
    recurringOccurrences,
    nextOccurrence,
    monthlySummary,
    upsertById,
    removeById,
  };

  if (typeof module === 'object' && module.exports) module.exports = BudgetCalc; // Node (opcjonalnie)
  else root.BudgetCalc = BudgetCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
