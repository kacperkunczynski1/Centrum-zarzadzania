/*
 * Lista zadań z terminami (zakładka „Lista zadań” centrum zarządzania).
 *
 * Czyste funkcje: nie dotykają strony (DOM) ani pamięci przeglądarki,
 * dlatego można je testować osobno (patrz testy.html).
 * Używane przez index.html jako globalny obiekt TasksCalc.
 *
 * Zadanie to obiekt: { id, title, deadline: 'RRRR-MM-DD', done, createdAt, updatedAt?, doneAt?, description? }
 * (description – opis zadania, tekst; starsze zadania go nie mają – wtedy traktowany jest jako pusty).
 * (deadline może też zawierać godzinę, np. '2026-12-02T23:59' lub '2026-12-02T22:59:00Z' – patrz deadlineParts).
 */
(function (root) {
  'use strict';

  const TITLE_MAX_LENGTH = 200;
  const DESCRIPTION_MAX_LENGTH = 5000;
  const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Czy tekst to istniejąca data w formacie RRRR-MM-DD (np. odrzuca 2026-02-30). */
  function isValidDate(text) {
    const match = DATE_PATTERN.exec(String(text ?? ''));
    if (!match) return false;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  function dateToTime(date) {
    return Date.parse(`${date}T00:00:00Z`);
  }

  /**
   * Sprawdza dane z formularza.
   * Zwraca { ok: true, value: { title, deadline } } lub { ok: false, errors: { title?, deadline? } }.
   */
  function validateTask({ title, deadline }) {
    const errors = {};
    const cleanTitle = String(title ?? '').trim().replace(/\s+/g, ' ');

    if (!cleanTitle) errors.title = 'Wpisz treść zadania.';
    else if (cleanTitle.length > TITLE_MAX_LENGTH) errors.title = `Zadanie może mieć najwyżej ${TITLE_MAX_LENGTH} znaków.`;

    if (!String(deadline ?? '').trim()) errors.deadline = 'Wybierz termin zadania.';
    else if (!isValidDate(deadline)) errors.deadline = 'Wybierz poprawną datę.';

    if (Object.keys(errors).length > 0) return { ok: false, errors };
    return { ok: true, value: { title: cleanTitle, deadline } };
  }

  /** Zostawia tylko poprawne zadania (ochrona przed uszkodzonymi danymi z pamięci). */
  function normalizeTasks(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((task) => task
      && typeof task === 'object'
      && typeof task.id === 'string'
      && typeof task.title === 'string'
      && task.title.trim() !== ''
      && deadlineParts(task.deadline) !== null); // sama data albo data z godziną
  }

  /** Lokalna data terminu 'RRRR-MM-DD' (także dla terminu z godziną). */
  function dateOf(deadline) {
    const parts = deadlineParts(deadline);
    return parts ? parts.date : null;
  }

  /** Klucz do sortowania po terminie: data, potem godzina (bez godziny – na końcu dnia). */
  function deadlineKey(deadline) {
    const parts = deadlineParts(deadline);
    return parts ? `${parts.date} ${parts.time ?? '24:00'}` : '';
  }

  /** Ile dni zostało do terminu (ujemne = po terminie, 0 = dziś). */
  function daysUntil(deadline, today) {
    return Math.round((dateToTime(dateOf(deadline)) - dateToTime(today)) / DAY_MS);
  }

  /** Stan terminu: 'done' | 'overdue' (po terminie) | 'today' | 'upcoming'. */
  function deadlineStatus(task, today) {
    if (task.done) return 'done';
    const days = daysUntil(task.deadline, today);
    if (days < 0) return 'overdue';
    if (days === 0) return 'today';
    return 'upcoming';
  }

  function pluralDays(count) {
    return count === 1 ? '1 dzień' : `${count} dni`;
  }

  /** Opis terminu po polsku, np. „dziś”, „jutro”, „za 3 dni”, „2 dni po terminie”. */
  function relativeLabel(deadline, today) {
    const days = daysUntil(deadline, today);
    if (days === 0) return 'dziś';
    if (days === 1) return 'jutro';
    if (days > 1) return `za ${pluralDays(days)}`;
    return `${pluralDays(-days)} po terminie`;
  }

  /**
   * Kolejność wyświetlania.
   *   active – niewykonane: najbliższy termin na górze (zadania po terminie są najwcześniej),
   *            przy tym samym terminie – wcześniej dodane wyżej;
   *   done   – wykonane: ostatnio oznaczone na górze.
   */
  function sortTasks(tasks) {
    const list = normalizeTasks(tasks);
    const active = list.filter((task) => !task.done).sort((a, b) => deadlineKey(a.deadline).localeCompare(deadlineKey(b.deadline))
      || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
    const done = list.filter((task) => task.done).sort((a, b) => String(b.doneAt ?? '').localeCompare(String(a.doneAt ?? ''))
      || deadlineKey(b.deadline).localeCompare(deadlineKey(a.deadline)));
    return { active, done };
  }

  /** Liczby do podsumowania: niewykonane, po terminie, na dziś, wykonane. */
  function summarizeTasks(tasks, today) {
    const list = normalizeTasks(tasks);
    const active = list.filter((task) => !task.done);
    return {
      active: active.length,
      overdue: active.filter((task) => deadlineStatus(task, today) === 'overdue').length,
      today: active.filter((task) => deadlineStatus(task, today) === 'today').length,
      done: list.length - active.length,
    };
  }

  const LOCAL_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
  const ZONED_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

  function pad(number) {
    return String(number).padStart(2, '0');
  }

  /**
   * Termin rozłożony na datę i godzinę w LOKALNEJ strefie czasowej użytkownika.
   *   'RRRR-MM-DD'                    -> { date, time: null }       (sama data – tak zapisuje formularz)
   *   'RRRR-MM-DDTGG:MM'              -> { date, time: 'GG:MM' }    (czas lokalny – bez przeliczania)
   *   'RRRR-MM-DDTGG:MM:SSZ' / '+01:00' -> przeliczone na lokalną datę i godzinę
   * null dla niepoprawnego terminu.
   */
  function deadlineParts(deadline) {
    const text = String(deadline ?? '').trim();
    if (isValidDate(text)) return { date: text, time: null };

    const local = LOCAL_DATETIME.exec(text);
    if (local) {
      const [, date, hours, minutes] = local;
      if (!isValidDate(date) || Number(hours) > 23 || Number(minutes) > 59) return null;
      return { date, time: `${hours}:${minutes}` };
    }

    if (ZONED_DATETIME.test(text)) {
      const moment = new Date(text);
      if (Number.isNaN(moment.getTime())) return null;
      return {
        date: `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`,
        time: `${pad(moment.getHours())}:${pad(moment.getMinutes())}`,
      };
    }
    return null;
  }

  /**
   * Zadania z terminem DOKŁADNIE na `today` (lokalna data 'RRRR-MM-DD') – porównywane same daty.
   * Kolejność: niewykonane przed wykonanymi; z godziną – od najwcześniejszej; bez godziny – na końcu.
   * Zwraca [{ task, time }].
   */
  function todayTasks(tasks, today) {
    if (!Array.isArray(tasks)) return [];
    return tasks
      .filter((task) => task && typeof task === 'object' && typeof task.id === 'string'
        && typeof task.title === 'string' && task.title.trim() !== '')
      .map((task) => ({ task, parts: deadlineParts(task.deadline) }))
      .filter(({ parts }) => parts && parts.date === today)
      .sort((a, b) => Number(Boolean(a.task.done)) - Number(Boolean(b.task.done))
        || (a.parts.time === null) - (b.parts.time === null)
        || String(a.parts.time ?? '').localeCompare(String(b.parts.time ?? ''))
        || String(a.task.createdAt ?? '').localeCompare(String(b.task.createdAt ?? '')))
      .map(({ task, parts }) => ({ task, time: parts.time }));
  }

  /**
   * Wszystkie zadania z id i treścią – także bez poprawnego terminu.
   * Używane przy zapisie, żeby zmiana jednego zadania nie usuwała zadań bez terminu.
   */
  function usableTasks(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((task) => task && typeof task === 'object'
      && typeof task.id === 'string' && typeof task.title === 'string' && task.title.trim() !== '');
  }

  /* ---------- Opis zadania ---------- */

  /** Opis zadania; starsze zadania bez pola description mają pusty opis. */
  function taskDescription(task) {
    return task && typeof task.description === 'string' ? task.description : '';
  }

  /**
   * Oczyszcza opis z formularza (końce linii, spacje na brzegach). Pusty opis jest dozwolony.
   * Zwraca { ok: true, value } lub { ok: false, error }.
   */
  function normalizeDescription(text) {
    const value = String(text ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
    if (value.length > DESCRIPTION_MAX_LENGTH) {
      return { ok: false, error: `Opis może mieć najwyżej ${DESCRIPTION_MAX_LENGTH} znaków.` };
    }
    return { ok: true, value };
  }

  /** Ustawia opis jednego zadania. Zwraca NOWĄ listę (pozostałe zadania bez zmian). */
  function setDescription(tasks, id, description, nowIso) {
    return usableTasks(tasks).map((task) => (task.id === id ? { ...task, description, updatedAt: nowIso } : task));
  }

  /* ---------- Kalendarz ---------- */

  function isoFromUtc(time) {
    const d = new Date(time);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  /**
   * Siatka miesiąca do kalendarza (tygodnie od poniedziałku).
   * month: 0–11. Zwraca tablicę tygodni, każdy to 7 dni { date: 'RRRR-MM-DD', inMonth }.
   */
  function monthGrid(year, month) {
    const first = Date.UTC(year, month, 1);
    const offset = (new Date(first).getUTCDay() + 6) % 7; // poniedziałek = 0
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const weeks = Math.ceil((offset + daysInMonth) / 7);
    const grid = [];
    for (let w = 0; w < weeks; w += 1) {
      const week = [];
      for (let d = 0; d < 7; d += 1) {
        const time = Date.UTC(year, month, 1 - offset + w * 7 + d);
        week.push({ date: isoFromUtc(time), inMonth: new Date(time).getUTCMonth() === ((month % 12) + 12) % 12 });
      }
      grid.push(week);
    }
    return grid;
  }

  /** Miesiąc przesunięty o `delta` (np. -1 = poprzedni), także przez granicę roku. */
  function shiftMonth({ year, month }, delta) {
    const d = new Date(Date.UTC(year, month + delta, 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
  }

  /**
   * Zadania pogrupowane po dniach terminu (lokalna data).
   *   byDate  – { 'RRRR-MM-DD': [{ task, time }] }: z godziną od najwcześniejszej, bez godziny na końcu;
   *   undated – zadania bez (poprawnego) terminu – nie da się ich umieścić w kalendarzu.
   */
  function calendarTasks(tasks) {
    const byDate = {};
    const undated = [];
    usableTasks(tasks).forEach((task) => {
      const parts = deadlineParts(task.deadline);
      if (!parts) {
        undated.push(task);
        return;
      }
      (byDate[parts.date] ||= []).push({ task, time: parts.time });
    });
    Object.values(byDate).forEach((items) => items.sort((a, b) => (a.time === null) - (b.time === null)
      || String(a.time ?? '').localeCompare(String(b.time ?? ''))
      || String(a.task.createdAt ?? '').localeCompare(String(b.task.createdAt ?? ''))));
    return { byDate, undated };
  }

  /** Dodaje zadanie albo podmienia istniejące o tym samym id. Zwraca NOWĄ listę. */
  function upsertTask(tasks, task) {
    const list = usableTasks(tasks);
    const exists = list.some((item) => item.id === task.id);
    return exists ? list.map((item) => (item.id === task.id ? task : item)) : [...list, task];
  }

  /** Usuwa zadanie o podanym id. Zwraca NOWĄ listę. */
  function removeTask(tasks, id) {
    return usableTasks(tasks).filter((task) => task.id !== id);
  }

  /** Oznacza zadanie jako wykonane / niewykonane. Zwraca NOWĄ listę. */
  function setDone(tasks, id, done, nowIso) {
    return usableTasks(tasks).map((task) => {
      if (task.id !== id) return task;
      if (done) return { ...task, done: true, doneAt: nowIso };
      const { doneAt, ...rest } = task;
      return { ...rest, done: false };
    });
  }

  const TasksCalc = {
    TITLE_MAX_LENGTH,
    DESCRIPTION_MAX_LENGTH,
    usableTasks,
    taskDescription,
    normalizeDescription,
    setDescription,
    monthGrid,
    shiftMonth,
    calendarTasks,
    isValidDate,
    validateTask,
    normalizeTasks,
    daysUntil,
    deadlineStatus,
    relativeLabel,
    sortTasks,
    summarizeTasks,
    deadlineParts,
    todayTasks,
    upsertTask,
    removeTask,
    setDone,
  };

  if (typeof module === 'object' && module.exports) module.exports = TasksCalc; // Node (opcjonalnie)
  else root.TasksCalc = TasksCalc; // przeglądarka
})(typeof window !== 'undefined' ? window : globalThis);
