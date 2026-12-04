/*
 * Centrum zarządzania – logika strony (widoki, zapis danych, chmura Claude).
 * Wczytywany przez index.html po modułach obliczeń (*-calc.js).
 */
'use strict';

/* =========================================================
   A. KONFIGURACJA
   ========================================================= */
const CONFIG = {
  storageKey: 'portfel-inwestycyjny:v1', // zmień "v1", gdy zmienisz strukturę danych
  locale: 'pl-PL',
  defaultCurrency: 'zł', // waluta pól, które nie mają własnej (np. suma wpłat)
  // Adres strony w Claude – tam dane zapisują się w chmurze (przycisk „Otwórz w nowej karcie”)
  appUrl: 'https://claude.ai/artifact/36nMvt2BfdSDZSwzwkavkY',
};

/*
 * Podział łącznej wartości portfela: RSPS i SDCA liczą się automatycznie.
 * Udział RSPS ustawiasz w zakładce RSPS lub SDCA (zapis w Store pod storageKey – przeglądarka + chmura);
 * SDCA to zawsze dopełnienie do 100%. rspsPercent / sdcaPercent to wartości domyślne (gdy nic nie zapisano).
 * SDCA dostaje resztę kwoty (łączna − RSPS), więc suma zawsze zgadza się co do grosza.
 */
const PORTFOLIO_SPLIT = {
  totalKey: 'portfolioTotal',
  rspsKey: 'rsps',
  sdcaKey: 'sdca',
  storageKey: 'split:rspsPercent',
  rspsPercent: 70,
  sdcaPercent: 30,
};

/** Obecny podział: { rspsPercent, sdcaPercent } – zapisany udział RSPS albo domyślny. */
function currentSplit() {
  const stored = Store.get(PORTFOLIO_SPLIT.storageKey);
  const rspsPercent = RspsCalc.isValidPercent(stored) ? stored : PORTFOLIO_SPLIT.rspsPercent;
  return { rspsPercent, sdcaPercent: RspsCalc.complementPercent(rspsPercent) };
}

/*
 * Rozdysponowanie RSPS: pozycje w dwóch sekcjach.
 * Kolejność na liście = kolejność na stronie (CASH zawsze pierwszy w Assets).
 */
const RSPS_ALLOCATION = {
  baseKey: 'rsps',            // podstawa obliczeń: wartość wpisana w polu RSPS
  storagePrefix: 'rspsAlloc', // przedrostek kluczy zapisu w pamięci
  currency: '$',
  withoutSignal: ['CASH'],   // pozycje bez sygnału LONG / SHORT
  groups: [
    { id: 'assets', title: 'Assets', items: ['CASH', 'BTC', 'ETH', 'SOL'] },
    {
      id: 'alts',
      title: 'Alts',
      items: [
        'LINK', 'BNB', 'HYPE', 'SUI', 'DOGE', 'PAXG', 'NEAR', 'ZRO',
        'XMR', 'OP', 'ICP', 'ARB', 'SHIB', 'DASH', 'ALGO', 'FIL',
        'INJ', 'XRP', 'ENA', 'ZEC', 'WLD', 'PUMP', 'PEPE', 'UNI',
      ],
    },
  ],
};

/*
 * Alokacje SDCA (zakładka SDCA).
 * BUDŻET: wartość SDCA (klucz 'sdca'), czyli sdcaPercent% łącznej wartości portfela
 * (patrz PORTFOLIO_SPLIT). Pozostało = budżet − suma alokacji.
 * PODSTAWA PROCENTÓW: budżet POZOSTAŁY przed daną alokacją (chronologicznie):
 *   w formularzu wpisujesz % alokacji, a kwota do kupienia = % × pozostały budżet
 *   (SdcaCalc.remainingBefore + SdcaCalc.amountFromRemaining);
 *   na liście procent = kwota / (budżet − suma wcześniejszych alokacji) × 100
 *   (SdcaCalc.computeRemainingShares).
 */
const SDCA_ALLOCATIONS = {
  budgetKey: 'sdca',
  storageKey: 'sdcaAllocations', // lista alokacji – osobno od danych RSPS
  currency: '$',
};

/*
 * Wyniki portfela (wykres na dole bloku portfela, pod zakładkami RSPS i SDCA).
 * Historia: jeden punkt dziennie – łączna wartość portfela, RSPS i SDCA z danego dnia
 * (ostatnia wartość z tego dnia). Zapisywana jak wszystkie dane: przeglądarka + chmura.
 */
const PERFORMANCE = {
  storageKey: 'performanceHistory',
  sources: { total: 'portfolioTotal', rsps: 'rsps', sdca: 'sdca' }, // skąd brane są wartości
  currency: '$',
  series: [
    { id: 'total', label: 'Portfel' },
    { id: 'rsps', label: 'RSPS' },
    { id: 'sdca', label: 'SDCA' },
  ],
  ranges: [
    { id: '7d', label: '7 dni' },
    { id: '1m', label: '1 mies.' },
    { id: '3m', label: '3 mies.' },
    { id: '1y', label: '1 rok' },
    { id: 'all', label: 'Wszystko' },
  ],
};

/*
 * Ceny live z konektora CoinGecko (strona w Claude wywołuje go przez capability "mcp").
 * Zapis w chmurze (Store): ostatnie ceny – 'live:prices', ilość coina RSPS – '<prefix>:<NAZWA>:holding',
 * cena zakupu BTC – w każdej alokacji SDCA (pola btc, btcPrice).
 */
const LIVE_PRICES = {
  server: 'CoinGecko',             // nazwa konektora w claude.ai
  marketsTool: 'get-coin-markets', // ceny bieżące (najwyżej 20 coinów na zapytanie)
  historyTool: 'get-coin-history', // cena z danego dnia (zakupy BTC w SDCA)
  refreshMs: 5 * 60 * 1000,        // odświeżanie cen, gdy strona jest otwarta
  storageKey: 'live:prices',
  currency: '$',
};

/*
 * Definicja bloków strony. Aby dodać nowy blok lub podblok,
 * wystarczy dopisać obiekt do tej listy – reszta zrobi się sama.
 *   id       – unikalny identyfikator bloku
 *   title    – nagłówek bloku
 *   field    – pole kwoty: { key (klucz zapisu), label, size?, currency?, readOnly?, hint? }
 *   variant  – opcjonalnie 'primary' (wyróżniony blok)
 *   children – opcjonalnie lista podbloków o tej samej budowie
 *   childrenLayout – opcjonalnie 'tabs': podbloki jako zakładki (domyślnie obok siebie)
 *   sections – opcjonalnie dodatkowe panele: { type, ... } (typy: SECTION_RENDERERS)
 */
const BLOCKS = [
  {
    id: 'portfolio',
    title: 'Całkowita wartość portfela',
    variant: 'primary',
    field: { key: 'portfolioTotal', label: 'Łączna wartość portfela', size: 'large', currency: '$' },
    childrenLayout: 'tabs',
    children: [
      {
        id: 'rsps',
        title: 'RSPS',
        field: {
          key: 'rsps',
          label: 'Wartość przypisana do RSPS',
          currency: '$',
          readOnly: true,
        },
        sections: [
          { type: 'split', target: 'rsps' },
          { type: 'allocation', badge: 'RSPS', title: 'Rozdysponowanie', config: RSPS_ALLOCATION },
        ],
      },
      {
        id: 'sdca',
        title: 'SDCA',
        field: {
          key: 'sdca',
          label: 'Wartość przypisana do SDCA',
          currency: '$',
          readOnly: true,
        },
        sections: [
          { type: 'split', target: 'sdca' },
          { type: 'sdcaAllocations', badge: 'SDCA', title: 'Alokacje', config: SDCA_ALLOCATIONS },
        ],
      },
    ],
    sections: [
      { type: 'live', title: 'Wartość live', config: LIVE_PRICES },
      { type: 'performance', title: 'Wyniki portfela', config: PERFORMANCE },
    ],
  },
  {
    id: 'deposits',
    title: 'Suma wszystkich wpłat',
    field: { key: 'depositsTotal', label: 'Łączna kwota wpłat', size: 'large' },
  },
];

/* =========================================================
   B. PAMIĘĆ (localStorage) – jedyne miejsce, które jej dotyka
   ========================================================= */
const Storage = {
  available: true,

  load() {
    try {
      const raw = localStorage.getItem(CONFIG.storageKey);
      const data = raw ? JSON.parse(raw) : {};
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      this.available = false;
      return {};
    }
  },

  save(data) {
    try {
      localStorage.setItem(CONFIG.storageKey, JSON.stringify(data));
      return true;
    } catch (err) {
      this.available = false;
      return false;
    }
  },
};

/* =========================================================
   C. STAN APLIKACJI – wartości + powiadamianie o zmianach
      (przyszłe obliczenia/wykresy mogą się tu "podpiąć")
   ========================================================= */
const Store = {
  values: {},
  listeners: [],

  init() {
    this.values = Storage.load();
  },

  get(key) {
    return this.values[key] ?? null;
  },

  set(key, value) {
    if (value === null) delete this.values[key];
    else this.values[key] = value;
    Storage.save(this.values);
    Cloud.schedule();
    this.listeners.forEach((fn) => fn(key, value, this.values));
  },

  /** Podmienia wszystkie wartości (np. na dane z chmury) i zgłasza tylko te, które się zmieniły. */
  replaceAll(newValues) {
    const previous = this.values;
    this.values = { ...newValues };
    Storage.save(this.values);
    const keys = new Set([...Object.keys(previous), ...Object.keys(this.values)]);
    keys.forEach((key) => {
      const before = previous[key] ?? null;
      const after = this.values[key] ?? null;
      if (before !== after) this.listeners.forEach((fn) => fn(key, after, this.values));
    });
  },

  /** Rejestruje funkcję wywoływaną po każdej zmianie wartości. */
  onChange(fn) {
    this.listeners.push(fn);
  },
};

/* =========================================================
   C2. CHMURA – synchronizacja z kontem Claude
       Działa, gdy strona jest otwarta w Claude (claude.ai).
       Dane trafiają do prywatnej części bazy: data/users/<Twoje id>/portfel
       – widoczne tylko dla zalogowanego właściciela danych.
       Otwarta jako zwykły plik strona używa tylko pamięci przeglądarki.
   ========================================================= */
const CLOUD_DOC_ID = 'portfel';
const CLOUD_SAVE_DELAY_MS = 800;   // zapis po krótkiej przerwie w pisaniu
const CLOUD_LOAD_TIMEOUT_MS = 10000;

const CLOUD_MESSAGES = {
  local: {
    badge: 'Zapis tylko na tym urządzeniu',
    footer: 'Dane są przechowywane wyłącznie w tej przeglądarce na tym urządzeniu.',
  },
  connecting: {
    badge: 'Łączenie z chmurą…',
    footer: 'Wczytywanie danych z Twojego konta Claude…',
  },
  saving: {
    badge: 'Zapisywanie w chmurze…',
    footer: 'Dane są zapisywane na Twoim koncie Claude i widoczne na każdym Twoim urządzeniu.',
  },
  synced: {
    badge: 'Zapisano w chmurze',
    footer: 'Dane są zapisywane na Twoim koncie Claude i widoczne na każdym Twoim urządzeniu.',
  },
  offline: {
    badge: 'Brak połączenia z chmurą',
    footer: 'Nie udało się jeszcze połączyć z chmurą. Zmiany są zapisane na tym urządzeniu i zostaną wysłane, gdy połączenie wróci.',
  },
  error: {
    badge: 'Błąd zapisu w chmurze',
    footer: 'Nie udało się zapisać w chmurze. Zmiany są na tym urządzeniu – spróbuj odświeżyć stronę.',
  },
};

const Cloud = {
  state: 'local',
  ref: null,
  dirty: false,     // są zmiany, których chmura jeszcze nie ma
  writing: false,   // trwa zapis (zawsze najwyżej jeden naraz)
  loaded: false,    // czy dane z chmury zostały już wczytane – wcześniej nic nie wysyłamy
  timer: null,
  stateListeners: [],

  isActive() {
    return this.ref !== null && this.state !== 'error';
  },

  onStateChange(fn) {
    this.stateListeners.push(fn);
  },

  setState(state) {
    this.state = state;
    this.stateListeners.forEach((fn) => fn(state));
  },

  async init() {
    if (!window.claude || typeof window.claude.use !== 'function') return; // zwykły plik

    this.setState('connecting');
    const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
    const userId = user ? await user.id() : null;
    if (!db || !userId) {
      this.setState('local'); // np. niezalogowany – zostaje pamięć przeglądarki
      return;
    }

    this.ref = db.collection(`data/users/${userId}`).doc(CLOUD_DOC_ID);
    const loadTimer = setTimeout(() => {
      if (this.state === 'connecting') this.setState('offline');
    }, CLOUD_LOAD_TIMEOUT_MS);

    this.ref.onSnapshot(
      (snap) => this.handleSnapshot(snap, loadTimer),
      () => {
        clearTimeout(loadTimer);
        this.setState('error');
      }
    );
  },

  handleSnapshot(snap, loadTimer) {
    const confirmed = !snap.metadata.fromCache;
    if (confirmed) clearTimeout(loadTimer);

    // Po wczytaniu: własne, jeszcze niewysłane zmiany mają pierwszeństwo przed tym, co przyszło z chmury.
    // Przy pierwszym wczytaniu dane z chmury zawsze wygrywają (nic nie zostało jeszcze wysłane).
    if (this.loaded && (snap.metadata.hasPendingWrites || this.dirty || this.writing)) return;

    if (snap.exists) {
      const remote = snap.data().values;
      Store.replaceAll(remote && typeof remote === 'object' ? remote : {});
    } else if (confirmed && Object.keys(Store.values).length > 0) {
      // Pierwsze połączenie: w chmurze nic nie ma – wysyłamy dane z tego urządzenia
      this.loaded = true;
      this.schedule(0);
      return;
    }

    if (confirmed) {
      const firstLoad = !this.loaded;
      this.loaded = true;
      // Poprawki zrobione zaraz po wczytaniu (np. podział 70/30, ilości coinów) – wysyłamy je
      if (firstLoad && this.dirty) {
        this.schedule();
        return;
      }
      this.setState('synced');
    }
  },

  /** Zaplanuj zapis wszystkich wartości (wiele szybkich zmian = jeden zapis). */
  schedule(delay = CLOUD_SAVE_DELAY_MS) {
    if (!this.ref) return;
    this.dirty = true;
    if (!this.loaded) return; // przed wczytaniem danych z chmury nic nie wysyłamy (ochrona przed nadpisaniem)
    this.setState('saving');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delay);
  },

  async flush() {
    if (this.writing) return; // trwający zapis sam wyśle nowsze zmiany, gdy skończy
    this.writing = true;
    while (this.dirty) {
      this.dirty = false;
      const saved = await this.write({ values: { ...Store.values }, updatedAt: new Date().toISOString() });
      if (!saved) {
        this.writing = false;
        this.dirty = true; // spróbujemy przy następnej zmianie
        this.setState('error');
        return;
      }
    }
    this.writing = false;
    this.setState('synced');
  },

  async write(body) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.ref.set(body);
        return true;
      } catch (err) {
        const transient = err && err.code === 'unavailable';
        if (!transient || attempt === 2) return false;
        await new Promise((resolve) => setTimeout(resolve, 500 + Math.random() * 1000));
      }
    }
    return false;
  },
};

/* =========================================================
   C3. CENY LIVE – konektor CoinGecko
       Działa na stronie w Claude, gdy masz połączony konektor CoinGecko.
       Bez niego strona działa jak wcześniej (na wpisanych wartościach).
   ========================================================= */
const LIVE_CACHE = { staleTime: 60 * 1000, gcTime: 15 * 60 * 1000 };
const LIVE_CONSENT_CODES = ['not_in_manifest', 'approval_required', 'consent_required'];
const LIVE_DENIAL_CODES = ['needs_reauth', 'server_not_connected', 'server_not_found', 'blocked_by_policy', 'selection_required', ...LIVE_CONSENT_CODES];
const LIVE_OFF_CODES = ['not_granted', 'capability_disabled', 'capability_removed'];
const LIVE_MESSAGES = {
  server_not_connected: 'Dodaj konektor CoinGecko w claude.ai → Ustawienia → Konektory, aby włączyć ceny live.',
  server_not_found: 'Konektor CoinGecko nie jest już dostępny – dodaj go ponownie w claude.ai → Ustawienia → Konektory.',
  needs_reauth: 'Połącz ponownie CoinGecko w claude.ai → Ustawienia → Konektory.',
  selection_required: 'Masz kilka konektorów CoinGecko – wybierz jeden, gdy claude.ai o to zapyta.',
  blocked_by_policy: 'Twoja organizacja blokuje konektor CoinGecko na tej stronie.',
  not_in_manifest: 'Ceny live wymagają Twojej zgody na użycie CoinGecko na tej stronie.',
  approval_required: 'Ceny live wymagają Twojej zgody na użycie CoinGecko na tej stronie.',
  consent_required: 'Ceny live wymagają Twojej zgody na użycie CoinGecko na tej stronie.',
  server_unavailable: 'CoinGecko chwilowo nie odpowiada – pokazuję ostatnie znane ceny.',
  rate_limited: 'Za dużo zapytań do CoinGecko – spróbuję ponownie za chwilę.',
  tool_error: 'CoinGecko zgłosił błąd przy pobieraniu cen – pokazuję ostatnie znane ceny.',
  upstream_error: 'Nie udało się pobrać cen z CoinGecko – pokazuję ostatnie znane ceny.',
};

const LivePrices = {
  mcp: null,
  state: 'off',      // off (strona poza Claude) | connecting | live | stale | error
  errorCode: null,
  prices: {},        // { idCoinGecko: cena w $ }
  updatedAt: null,   // ms – kiedy CoinGecko podał te ceny
  listeners: [],
  unwatch: [],
  retried: false,

  onChange(fn) {
    this.listeners.push(fn);
  },

  setState(state) {
    this.state = state;
    this.listeners.forEach((fn) => fn(this));
  },

  /** Czy można liczyć wartości z cen (są ceny i nie odebrano dostępu). */
  usable() {
    return Object.keys(this.prices).length > 0 && !LIVE_DENIAL_CODES.includes(this.errorCode);
  },

  /** Czy ceny są świeże – tylko wtedy zapamiętujemy z nich ilości i ceny zakupu. */
  fresh() {
    return this.state === 'live';
  },

  price(id) {
    return this.usable() ? this.prices[id] ?? null : null;
  },

  /** Wszystkie coiny do pobrania: pozycje RSPS + BTC dla SDCA. */
  ids() {
    const ids = RSPS_ALLOCATION.groups.flatMap((group) => group.items).map((t) => LiveCalc.idFor(t)).filter(Boolean);
    return [...new Set([LiveCalc.SDCA_COIN_ID, ...ids])];
  },

  /** Ceny zapisane w chmurze (np. pobrane na innym urządzeniu) – nowsze zastępują starsze. */
  adoptSaved() {
    const saved = Store.get(LIVE_PRICES.storageKey);
    if (!saved || typeof saved !== 'object' || !saved.prices || typeof saved.prices !== 'object') return;
    if (!Number.isFinite(saved.updatedAt) || (this.updatedAt && saved.updatedAt <= this.updatedAt)) return;
    const prices = LiveCalc.parseMarkets({ coins: Object.entries(saved.prices).map(([id, currentPrice]) => ({ id, currentPrice })) });
    this.prices = { ...this.prices, ...prices };
    this.updatedAt = saved.updatedAt;
    this.listeners.forEach((fn) => fn(this));
  },

  async init() {
    this.adoptSaved();
    Store.onChange((key) => {
      if (key === LIVE_PRICES.storageKey) this.adoptSaved();
    });
    if (!window.claude || typeof window.claude.use !== 'function') {
      this.setState('off'); // zwykły plik – zostają ostatnie zapisane ceny
      return;
    }
    this.setState('connecting');
    this.mcp = await window.claude.use('mcp');
    if (!this.mcp) {
      this.setState('off');
      return;
    }
    await this.start();
  },

  /** Pierwsze zapytanie przez callTool (claude.ai może tu zapytać o zgodę), potem stałe odświeżanie. */
  async start() {
    const groups = LiveCalc.chunk(this.ids());
    this.retried = false;
    try {
      const result = await this.mcp.callTool(LIVE_PRICES.server, LIVE_PRICES.marketsTool, { ids: groups[0] }, { cache: LIVE_CACHE });
      this.receive(result);
    } catch (err) {
      this.fail(err);
      if (!err || !err.retryable) return;
    }
    this.unwatch.forEach((stop) => stop());
    this.unwatch = groups.map((ids) => this.mcp.watchTool(
      LIVE_PRICES.server,
      LIVE_PRICES.marketsTool,
      { ids },
      (event) => (event.type === 'data' ? this.receive(event.result) : this.fail(event.error)),
      { cache: LIVE_CACHE, refetchInterval: LIVE_PRICES.refreshMs }
    ));
  },

  receive(result) {
    const fresh = LiveCalc.parseMarkets(result && result.payload);
    if (!Object.keys(fresh).length) return;
    const at = result.cache && Number.isFinite(result.cache.storedAt) ? result.cache.storedAt : Date.now();
    this.prices = { ...this.prices, ...fresh };
    this.updatedAt = Math.max(this.updatedAt || 0, at);
    this.errorCode = null;
    const saved = Store.get(LIVE_PRICES.storageKey);
    if (!saved || saved.updatedAt !== this.updatedAt || Object.keys(saved.prices || {}).length !== Object.keys(this.prices).length) {
      Store.set(LIVE_PRICES.storageKey, { prices: { ...this.prices }, updatedAt: this.updatedAt });
    }
    this.setState('live');
  },

  fail(error) {
    const code = error && typeof error.code === 'string' ? error.code : 'upstream_error';
    if (LIVE_OFF_CODES.includes(code)) {
      this.setState('off');
      return;
    }
    this.errorCode = code;
    if (LIVE_DENIAL_CODES.includes(code)) {
      this.setState('error'); // brak dostępu: ceny nie są pokazywane jako aktualne
      return;
    }
    this.setState(Object.keys(this.prices).length ? 'stale' : 'error');
    if (error && error.retryable && !this.retried) {
      this.retried = true;
      const wait = Math.min(60000, (error.retryAfterMs || 0) + 1000 + Math.random() * 2000);
      setTimeout(() => this.refresh(), wait);
    }
  },

  /** Ręczne odświeżenie (przycisk). Przy braku zgody pyta o nią ponownie. */
  refresh() {
    if (!this.mcp) return;
    if (LIVE_DENIAL_CODES.includes(this.errorCode) || !this.unwatch.length) {
      this.setState('connecting');
      this.start();
      return;
    }
    this.retried = false;
    this.mcp.invalidate(LIVE_PRICES.server, LIVE_PRICES.marketsTool).catch(() => {});
  },

  /** Cena BTC z dnia zakupu (dziś i później – cena bieżąca). null, gdy się nie da. */
  async btcPriceOn(date) {
    if (!this.mcp || !this.fresh()) return null;
    if (date >= DateText.today()) return this.price(LiveCalc.SDCA_COIN_ID);
    try {
      const result = await this.mcp.callTool(LIVE_PRICES.server, LIVE_PRICES.historyTool,
        { id: LiveCalc.SDCA_COIN_ID, date }, { cache: { staleTime: 7 * 864e5, gcTime: 7 * 864e5 } });
      return LiveCalc.parseHistoryPrice(result.payload);
    } catch (err) {
      return null; // spróbujemy przy następnym odświeżeniu cen
    }
  },
};

/* =========================================================
   D. KWOTY – parsowanie, walidacja i formatowanie
   ========================================================= */
const Money = {
  formatter: new Intl.NumberFormat(CONFIG.locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),

  /**
   * Zamienia tekst z pola na liczbę.
   * Zwraca { ok: true, value } lub { ok: false, error }.
   * Puste pole = { ok: true, value: null }.
   */
  parse(text) {
    const cleaned = String(text).replace(/\s/g, ''); // spacje, w tym twarde (separatory tysięcy)

    if (cleaned === '') return { ok: true, value: null };
    if (cleaned.startsWith('-')) return { ok: false, error: 'Kwota nie może być ujemna.' };
    if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(cleaned)) {
      return { ok: false, error: 'Wpisz liczbę, np. 1250 lub 1250,50.' };
    }

    const value = Number(cleaned.replace(',', '.'));
    if (!Number.isFinite(value)) return { ok: false, error: 'Liczba jest zbyt duża.' };
    return { ok: true, value };
  },

  /** Czytelny zapis kwoty, np. 12 345,67 */
  format(value) {
    return value === null ? '' : this.formatter.format(value);
  },

  /** Zapis do edycji: bez separatorów tysięcy, z przecinkiem dziesiętnym. */
  toEditable(value) {
    return value === null ? '' : String(value).replace('.', ',');
  },
};

/* =========================================================
   E. KOMPONENTY INTERFEJSU
   ========================================================= */

/** Tworzy element HTML z klasami i (opcjonalnie) tekstem. */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Pole do wpisywania kwoty, połączone ze stanem aplikacji. */
function createMoneyField({ key, label, size, currency = CONFIG.defaultCurrency, readOnly = false, hint }) {
  const inputId = `field-${key}`;

  const classes = ['field'];
  if (size === 'large') classes.push('field--large');
  if (readOnly) classes.push('field--readonly');
  const wrapper = el('div', classes.join(' '));
  const labelEl = el('label', 'field__label', label);
  labelEl.htmlFor = inputId;

  const control = el('div', 'field__control');
  const input = el('input', 'field__input');
  Object.assign(input, {
    id: inputId,
    type: 'text',              // "text" + inputmode pozwala na przecinek i ładne formatowanie
    inputMode: 'decimal',
    autocomplete: 'off',
    spellcheck: false,
    placeholder: '0,00',
    readOnly,                  // pole liczone automatycznie nie przyjmuje wpisów
  });
  const suffix = el('span', 'field__suffix', currency);
  const error = el('span', 'field__error');
  error.id = `${inputId}-error`;
  error.setAttribute('aria-live', 'polite');
  input.setAttribute('aria-describedby', error.id);

  control.append(input, suffix);
  wrapper.append(labelEl, control);
  if (hint) {
    const hintEl = el('span', 'field__hint', hint);
    hintEl.id = `${inputId}-hint`;
    input.setAttribute('aria-describedby', `${hintEl.id} ${error.id}`);
    wrapper.append(hintEl);
  }
  wrapper.append(error);

  function showError(message) {
    wrapper.classList.toggle('is-invalid', Boolean(message));
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    error.textContent = message || '';
  }

  // Wartość początkowa z pamięci
  input.value = Money.format(Store.get(key));

  // Podczas edycji pokazujemy "surową" liczbę, łatwą do poprawiania
  input.addEventListener('focus', () => {
    if (!readOnly && !wrapper.classList.contains('is-invalid')) {
      input.value = Money.toEditable(Store.get(key));
    }
  });

  // Każda poprawna zmiana jest od razu zapisywana
  input.addEventListener('input', () => {
    const result = Money.parse(input.value);
    if (result.ok) {
      showError('');
      Store.set(key, result.value);
    } else {
      showError(`${result.error} Ta wartość nie została zapisana.`);
    }
  });

  // Po wyjściu z pola – ładne formatowanie (jeśli wartość jest poprawna)
  input.addEventListener('blur', () => {
    if (Money.parse(input.value).ok) {
      input.value = Money.format(Store.get(key));
    }
  });

  // Zmiana z zewnątrz (np. z chmury lub z podziału portfela), gdy pole nie jest właśnie edytowane
  Store.onChange((changedKey) => {
    if (changedKey === key && (readOnly || document.activeElement !== input)) {
      showError('');
      input.value = Money.format(Store.get(key));
    }
  });

  return wrapper;
}

/** Blok (karta) z tytułem, polem kwoty i ewentualnymi podblokami. */
function createBlock(block, { isChild = false, inTab = false } = {}) {
  const classes = ['block'];
  if (inTab) classes.push('block--tab');
  else if (isChild) classes.push('block--child');
  if (block.variant) classes.push(`block--${block.variant}`);

  const section = el('section', classes.join(' '));
  section.dataset.block = block.id;

  // W zakładce nazwę pokazuje sam przycisk zakładki
  if (!inTab) section.append(el(isChild ? 'h3' : 'h2', 'block__title', block.title));

  if (block.field) section.append(createMoneyField(block.field));

  if (block.children && block.children.length) {
    if (block.childrenLayout === 'tabs') {
      section.append(createTabs(block));
    } else {
      const children = el('div', 'block__children');
      block.children.forEach((child) => children.append(createBlock(child, { isChild: true })));
      section.append(children);
    }
  }

  if (block.sections && block.sections.length) {
    block.sections.forEach((extra) => section.append(SECTION_RENDERERS[extra.type](extra)));
  }

  return section;
}

/**
 * Zakładki: każdy podblok to osobna zakładka (np. RSPS, SDCA).
 * Wszystkie zakładki są tworzone raz i tylko ukrywane, więc przełączanie jest
 * natychmiastowe, a wpisane dane zostają (zapisuje je Store, jak wszędzie).
 * Otwarta zakładka też jest zapisywana w Store – w przeglądarce i w chmurze –
 * więc na każdym urządzeniu strona otwiera się na ostatnio używanej zakładce.
 */
function createTabs(block) {
  const tabKey = `ui:tab:${block.id}`;
  const isTab = (id) => block.children.some((child) => child.id === id);
  const initialId = isTab(Store.get(tabKey)) ? Store.get(tabKey) : block.children[0].id;
  let chosenHere = false; // po wyborze na tym urządzeniu nie przełączamy się za innymi

  const root = el('div', 'tabs');
  const list = el('div', 'tabs__list');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', `${block.title}: wybór widoku`);

  const tabs = [];
  const panels = [];

  function select(id, { focus = false, save = true } = {}) {
    tabs.forEach((tab) => {
      const active = tab.dataset.tab === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    });
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.block !== id;
    });
    if (save && Store.get(tabKey) !== id) Store.set(tabKey, id);
  }

  block.children.forEach((child, index) => {
    const tab = el('button', 'tabs__tab', child.title);
    Object.assign(tab, { type: 'button', id: `tab-${child.id}` });
    tab.dataset.tab = child.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `tabpanel-${child.id}`);
    tab.addEventListener('click', () => {
      chosenHere = true;
      select(child.id);
    });
    tab.addEventListener('keydown', (event) => {
      const last = block.children.length - 1;
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      chosenHere = true;
      const target = block.children[(next + last + 1) % (last + 1)];
      select(target.id, { focus: true });
    });

    const panel = createBlock(child, { isChild: true, inTab: true });
    panel.id = `tabpanel-${child.id}`;
    panel.classList.add('tabs__panel');
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);

    tabs.push(tab);
    panels.push(panel);
    list.append(tab);
  });

  root.append(list, ...panels);
  select(initialId, { save: false });

  // Zakładka wczytana z chmury (np. ostatnio używana na innym urządzeniu)
  Store.onChange((key, value) => {
    if (key === tabKey && !chosenHere && isTab(value)) select(value, { save: false });
  });
  return root;
}

/* =========================================================
   E2. KOMPONENT: ROZDYSPONOWANIE (np. RSPS)
       Tylko wyświetlanie – obliczenia są w pliku rsps-calc.js
   ========================================================= */
const Percent = {
  formatter: new Intl.NumberFormat(CONFIG.locale, { maximumFractionDigits: 4 }),

  format(value) {
    return value === null ? '' : this.formatter.format(value);
  },

  toEditable(value) {
    return value === null ? '' : String(value).replace('.', ',');
  },
};

/** Kwota z walutą, np. 1 250,00 $ */
function formatAmount(value, currency) {
  return `${Money.format(value)} ${currency}`;
}

/** Klucze zapisu dla jednej pozycji. */
function allocationKeys(prefix, name) {
  return {
    percent: `${prefix}:${name}:percent`,
    current: `${prefix}:${name}:current`,
    signal: `${prefix}:${name}:signal`,
    holding: `${prefix}:${name}:holding`, // { qty, basis, price, at } – ilość coina wyliczona z ceny
  };
}

/** Małe pole liczbowe do wierszy tabeli, połączone ze stanem aplikacji. */
function createCompactInput({ key, ariaLabel, suffix, placeholder, parse, format, toEditable, errorEl }) {
  const control = el('div', 'compact-input');
  const input = el('input', 'compact-input__field');
  Object.assign(input, {
    id: `field-${key}`,
    type: 'text',
    inputMode: 'decimal',
    autocomplete: 'off',
    spellcheck: false,
    placeholder,
  });
  input.setAttribute('aria-label', ariaLabel);
  input.setAttribute('aria-describedby', errorEl.id);
  control.append(input, el('span', 'compact-input__suffix', suffix));

  function showError(message) {
    control.classList.toggle('is-invalid', Boolean(message));
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    errorEl.textContent = message || '';
    const box = errorEl.parentElement;
    if (box) box.hidden = !Array.from(box.children).some((child) => child.textContent);
  }

  input.value = format(Store.get(key));

  input.addEventListener('focus', () => {
    if (!control.classList.contains('is-invalid')) input.value = toEditable(Store.get(key));
  });

  input.addEventListener('input', () => {
    const result = parse(input.value);
    if (result.ok) {
      showError('');
      Store.set(key, result.value);
    } else {
      showError(`${ariaLabel}: ${result.error} Nie zapisano.`);
    }
  });

  input.addEventListener('blur', () => {
    if (parse(input.value).ok) input.value = format(Store.get(key));
  });

  // Zmiana z zewnątrz (np. z okna wklejania), gdy pole nie jest właśnie edytowane
  Store.onChange((changedKey) => {
    if (changedKey === key && document.activeElement !== input) {
      showError('');
      input.value = format(Store.get(key));
    }
  });

  return control;
}

const SIGNAL_LABELS = { long: 'LONG', short: 'SHORT' };

/** Przełącznik sygnału: LONG albo SHORT. Ponowne kliknięcie wybranego usuwa sygnał. */
function createSignalToggle({ key, name }) {
  const group = el('div', 'signal');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', `${name}, sygnał`);

  const buttons = RspsCalc.SIGNALS.map((signal) => {
    const button = el('button', `signal__option signal__option--${signal}`, SIGNAL_LABELS[signal]);
    button.type = 'button';
    button.dataset.signal = signal;
    button.addEventListener('click', () => {
      const current = RspsCalc.normalizeSignal(Store.get(key));
      Store.set(key, current === signal ? null : signal);
    });
    return button;
  });

  function update() {
    const current = RspsCalc.normalizeSignal(Store.get(key));
    buttons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.signal === current)));
  }

  group.append(...buttons);
  update();
  Store.onChange((changedKey) => {
    if (changedKey === key) update();
  });
  return group;
}

/** Przycisk „Wklej sygnały” i okno do wklejenia tekstu z sygnałami. */
function createSignalImport(config) {
  const names = config.groups.flatMap((group) => group.items);
  const options = { names, withoutSignal: config.withoutSignal || [] };
  const textareaId = `signal-import-${config.storagePrefix}`;

  const bar = el('div', 'alloc__actions');
  const openButton = el('button', 'button', 'Wklej sygnały i udziały');
  openButton.type = 'button';
  const status = el('span', 'alloc__actions-status');
  status.setAttribute('role', 'status');
  bar.append(openButton, status);

  const dialog = el('dialog', 'dialog');
  dialog.setAttribute('aria-labelledby', `${textareaId}-title`);
  const form = el('form', 'dialog__form');
  const title = el('h3', 'dialog__title', 'Wklej sygnały i udziały');
  title.id = `${textareaId}-title`;
  const hint = el('p', 'dialog__hint',
    'Każda pozycja z sygnałem LONG / SHORT i udziałem ze znakiem %, np. „BTC LONG 25%”, ' +
    '„ETH: short 10,5%”, „CASH 15%”. Pozycje, które miały sygnał, a nie ma ich w tekście, ' +
    'dostaną udział 0% (sprzedaż całości) i stracą sygnał.');
  const label = el('label', 'dialog__label', 'Tekst z sygnałami i udziałami');
  label.htmlFor = textareaId;
  const textarea = el('textarea', 'dialog__textarea');
  Object.assign(textarea, { id: textareaId, spellcheck: false, placeholder: 'CASH 10%\nBTC LONG 40%\nETH SHORT 20%\nLINK LONG 30%' });
  const preview = el('div', 'dialog__preview');
  preview.setAttribute('aria-live', 'polite');

  const actions = el('div', 'dialog__actions');
  const cancelButton = el('button', 'button button--ghost', 'Anuluj');
  cancelButton.type = 'button';
  const okButton = el('button', 'button', 'OK');
  okButton.type = 'submit';
  actions.append(cancelButton, okButton);

  form.append(title, hint, label, textarea, preview, actions);
  dialog.append(form);
  bar.append(dialog);

  let parsed = RspsCalc.parseSignalText('', options);
  let closed = [];

  /** Obecne sygnały wszystkich pozycji, potrzebne do wykrycia pozycji do zamknięcia. */
  function currentSignals() {
    return names.map((name) => ({
      name,
      signal: Store.get(allocationKeys(config.storagePrefix, name).signal),
    }));
  }

  function renderPreview() {
    parsed = RspsCalc.parseSignalText(textarea.value, options);
    const hasData = parsed.signals.length > 0 || parsed.percents.length > 0;
    closed = hasData ? RspsCalc.findClosedPositions(currentSignals(), parsed) : [];

    const signalOf = new Map(parsed.signals.map((s) => [s.name, s.signal]));
    const percentOf = new Map(parsed.percents.map((p) => [p.name, p.percent]));
    const recognized = names.filter((name) => signalOf.has(name) || percentOf.has(name));
    const parts = [];

    if (!hasData) {
      parts.push(el('p', 'dialog__muted', 'Nie rozpoznano jeszcze żadnej pozycji.'));
    } else {
      parts.push(el('p', null, `Rozpoznane pozycje: ${recognized.length}`));
      const chips = el('div', 'dialog__chips');
      recognized.forEach((name) => {
        const signal = signalOf.get(name);
        const text = [name, signal && SIGNAL_LABELS[signal], percentOf.has(name) && `${Percent.format(percentOf.get(name))}%`]
          .filter(Boolean).join(' ');
        chips.append(el('span', `signal-chip signal-chip--${signal || 'none'}`, text));
      });
      parts.push(chips);
    }
    if (closed.length) {
      parts.push(el('p', 'dialog__danger',
        `Do zamknięcia (udział 0%, sprzedaż całości): ${closed.join(', ')}.`));
    }
    if (parsed.invalidPercents.length) {
      parts.push(el('p', 'dialog__note',
        `Pominięto procenty spoza zakresu 0–100: ${parsed.invalidPercents.join(', ')}.`));
    }
    if (parsed.skipped.length) {
      parts.push(el('p', 'dialog__note', `Sygnał pominięty (pozycja bez sygnału): ${parsed.skipped.join(', ')}.`));
    }
    if (parsed.conflicts.length) {
      parts.push(el('p', 'dialog__note', `Sprzeczne dane dla: ${parsed.conflicts.join(', ')}. Użyto ostatnich.`));
    }
    if (parsed.unmatched.length) {
      const shown = parsed.unmatched.slice(0, 5).map((line) => `„${line}”`).join(', ');
      const more = parsed.unmatched.length > 5 ? ` i ${parsed.unmatched.length - 5} więcej` : '';
      parts.push(el('p', 'dialog__note', `Nierozpoznane linie (${parsed.unmatched.length}): ${shown}${more}.`));
    }

    preview.replaceChildren(...parts);
    okButton.disabled = !hasData;
  }

  function closeDialog() {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  openButton.addEventListener('click', () => {
    textarea.value = '';
    renderPreview();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    textarea.focus();
  });

  textarea.addEventListener('input', renderPreview);
  cancelButton.addEventListener('click', closeDialog);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (parsed.signals.length === 0 && parsed.percents.length === 0) return;
    const keysOf = (name) => allocationKeys(config.storagePrefix, name);

    parsed.signals.forEach(({ name, signal }) => Store.set(keysOf(name).signal, signal));
    parsed.percents.forEach(({ name, percent }) => Store.set(keysOf(name).percent, percent));
    closed.forEach((name) => {
      Store.set(keysOf(name).percent, 0);
      Store.set(keysOf(name).signal, null);
    });

    const summaryParts = [`sygnały: ${parsed.signals.length}`, `udziały: ${parsed.percents.length}`];
    if (closed.length) summaryParts.push(`zamknięte pozycje: ${closed.length}`);
    status.textContent = `Wpisano ${summaryParts.join(', ')}.`;
    closeDialog();
  });

  return bar;
}

function createAllocationCell(area, label, content) {
  const cell = el('div', `alloc__cell alloc__cell--${area}`);
  if (label) cell.append(el('span', 'alloc__cell-label', label));
  cell.append(content);
  return cell;
}

function createAllocationHead() {
  const head = el('div', 'alloc__head');
  head.setAttribute('aria-hidden', 'true');
  ['Pozycja', 'Sygnał', 'Udział docelowy', 'Obecna wartość', 'Kwota docelowa', 'Rotacja']
    .forEach((text) => head.append(el('span', null, text)));
  return head;
}

/** Jeden wiersz: nazwa, procent, obecna wartość, kwota docelowa, rotacja. */
function createAllocationRow(name, { storagePrefix, currency, withoutSignal = [] }) {
  const keys = allocationKeys(storagePrefix, name);
  const row = el('div', 'alloc__row');

  const errors = el('div', 'alloc__errors');
  errors.hidden = true;
  errors.setAttribute('aria-live', 'polite');
  const percentError = el('span', 'alloc__error');
  percentError.id = `field-${keys.percent}-error`;
  const currentError = el('span', 'alloc__error');
  currentError.id = `field-${keys.current}-error`;
  errors.append(percentError, currentError);

  const percentInput = createCompactInput({
    key: keys.percent,
    ariaLabel: `${name}, udział docelowy`,
    suffix: '%',
    placeholder: '0',
    parse: (text) => RspsCalc.parsePercent(text),
    format: (value) => Percent.format(value),
    toEditable: (value) => Percent.toEditable(value),
    errorEl: percentError,
  });

  const currentInput = createCompactInput({
    key: keys.current,
    ariaLabel: `${name}, obecna wartość`,
    suffix: currency,
    placeholder: '0,00',
    parse: (text) => Money.parse(text),
    format: (value) => Money.format(value),
    toEditable: (value) => Money.toEditable(value),
    errorEl: currentError,
  });

  const target = el('span', 'alloc__amount', '—');
  const rotation = el('span', 'alloc__rotation', '—');
  const signal = withoutSignal.includes(name)
    ? el('span') // pusta komórka, żeby kolumny się nie przesunęły
    : createSignalToggle({ key: keys.signal, name });

  const live = el('span', 'alloc__live'); // ilość coina i wartość po cenie live
  const currentCell = createAllocationCell('current', 'Obecna wartość', currentInput);
  currentCell.append(live);

  row.append(
    createAllocationCell('name', null, el('span', 'alloc__name', name)),
    createAllocationCell('signal', null, signal),
    createAllocationCell('percent', 'Udział docelowy', percentInput),
    currentCell,
    createAllocationCell('target', 'Kwota docelowa', target),
    createAllocationCell('rotation', 'Rotacja', rotation),
    errors
  );

  return { row, target, rotation, live };
}

function renderAllocationBase(node, base, currency) {
  if (base === null) {
    node.textContent = 'Wpisz wartość RSPS powyżej, aby obliczyć kwoty docelowe.';
  } else if (base === 0) {
    node.textContent = `Wartość RSPS wynosi ${formatAmount(0, currency)}, więc wszystkie kwoty docelowe są równe 0.`;
  } else {
    node.replaceChildren('Podstawa obliczeń: wartość RSPS ', el('strong', null, formatAmount(base, currency)));
  }
}

function renderAllocationSummary(node, summary) {
  const pct = (value) => `${Percent.format(value)}%`;
  const notes = {
    complete: 'Suma wynosi 100%, rozdysponowanie jest kompletne.',
    under: `Brakuje ${pct(summary.missing)} do 100%. Rotacja jest niekompletna.`,
    over: `Suma przekracza 100% o ${pct(summary.excess)}. Rozdysponowanie jest niespójne.`,
    empty: 'Nie wpisano jeszcze żadnego udziału.',
  };
  node.className = `alloc__summary is-${summary.status}`;
  node.replaceChildren(
    el('span', 'alloc__summary-label', 'Suma udziałów'),
    el('span', 'alloc__summary-value', pct(summary.total)),
    el('span', 'alloc__summary-note', notes[summary.status])
  );
}

function renderAllocationRow(outputs, row, currency) {
  outputs.target.textContent = row.target === null ? '—' : formatAmount(row.target, currency);

  const r = row.rotation;
  const labels = {
    buy: () => `Kup ${formatAmount(r.amount, currency)}`,
    sell: () => `Sprzedaj ${formatAmount(r.amount, currency)}`,
    hold: () => 'Bez zmian',
  };
  outputs.rotation.className = `alloc__rotation${r ? ` is-${r.action}` : ''}`;
  outputs.rotation.textContent = r ? labels[r.action]() : '—';
}

const Quantity = new Intl.NumberFormat(CONFIG.locale, { maximumSignificantDigits: 6 });

/** Zmiana względem kwoty bazowej, np. „+12,5%” z klasą koloru; null bez danych. */
function gainSpan(value, cost) {
  const g = LiveCalc.gain(value, cost);
  if (!g || g.changePercent === null || g.change === 0) return null; // bez zmiany – nic nie pokazujemy
  const sign = g.change > 0 ? '+' : '';
  return el('span', g.change > 0 ? 'is-up' : 'is-down', `${g.change > 0 ? '▲' : '▼'} ${sign}${Percent.format(g.changePercent)}%`);
}

/** Linia pod „Obecna wartość”: ilość coina, wartość po cenie live i zmiana od wpisania. */
function renderLiveLine(node, name, liveRow, holding, currency) {
  if (!liveRow || liveRow.source !== 'live') {
    node.textContent = liveRow && liveRow.source === 'entered' && LivePrices.fresh()
      ? 'liczę ilość z ceny live…'
      : '';
    return;
  }
  const parts = [`${Quantity.format(liveRow.qty)} ${name} · teraz ${formatAmount(liveRow.live, currency)} `];
  const change = holding ? gainSpan(liveRow.live, holding.basis) : null;
  node.replaceChildren(...parts, ...(change ? [change] : []));
}

/** Panel rozdysponowania: podsumowanie + sekcje (np. Assets, Alts). */
function createAllocationPanel({ badge, title, config }) {
  const panel = el('section', 'alloc');

  const header = el('div', 'alloc__header');
  const heading = el('h3', 'alloc__title');
  heading.append(el('span', 'alloc__badge', badge), title);
  const baseInfo = el('p', 'alloc__base');
  header.append(heading, baseInfo);

  const summary = el('div', 'alloc__summary');
  summary.setAttribute('role', 'status');

  panel.append(header, summary, createSignalImport(config));

  const outputs = {}; // nazwa pozycji -> elementy z wynikami
  config.groups.forEach((group) => {
    const groupEl = el('div', 'alloc__group');
    groupEl.dataset.group = group.id;
    groupEl.append(el('h4', 'alloc__group-title', group.title), createAllocationHead());
    group.items.forEach((name) => {
      const { row, target, rotation, live } = createAllocationRow(name, config);
      outputs[name] = { target, rotation, live };
      groupEl.append(row);
    });
    panel.append(groupEl);
  });

  function refresh() {
    const liveRows = computeLiveTotals().rsps.rows;
    const items = config.groups.flatMap((group) => group.items).map((name) => {
      const keys = allocationKeys(config.storagePrefix, name);
      const liveRow = liveRows[name];
      // Rotacja liczy się od wartości live, gdy jest cena; inaczej od wpisanej obecnej wartości
      const current = liveRow && liveRow.source === 'live' ? liveRow.live : Store.get(keys.current);
      return { id: name, percent: Store.get(keys.percent), current };
    });
    const result = RspsCalc.computeAllocation({ base: Store.get(config.baseKey), items });

    renderAllocationBase(baseInfo, result.base, config.currency);
    renderAllocationSummary(summary, result.summary);
    result.rows.forEach((row) => renderAllocationRow(outputs[row.id], row, config.currency));
    Object.entries(outputs).forEach(([name, out]) => {
      const keys = allocationKeys(config.storagePrefix, name);
      renderLiveLine(out.live, name, liveRows[name], Store.get(keys.holding), config.currency);
    });
  }

  Store.onChange(refresh); // przelicza po każdej zmianie (także wartości RSPS)
  LivePrices.onChange(refresh); // i po każdej zmianie cen
  refresh();
  return panel;
}

/* =========================================================
   E3. KOMPONENT: ALOKACJE SDCA
       Tylko wyświetlanie – obliczenia są w pliku sdca-calc.js
   ========================================================= */
const DateText = {
  formatter: new Intl.DateTimeFormat(CONFIG.locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }),

  /** '2026-11-17' -> '17.11.2026' */
  format(isoDate) {
    return this.formatter.format(new Date(`${isoDate}T00:00:00Z`));
  },

  /** Dzisiejsza data (lokalnie) w formacie RRRR-MM-DD. */
  today() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  },
};

function pluralAllocations(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (count === 1) return '1 alokacja';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} alokacje`;
  return `${count} alokacji`;
}

function createAllocationId() {
  return `a_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function createButton(text, className, onClick, ariaLabel) {
  const button = el('button', className, text);
  button.type = 'button';
  if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
  button.addEventListener('click', onClick);
  return button;
}

/** Pole formularza: etykieta, pole w stylu compact-input, komunikat błędu. */
function createFormField({ id, label, input, suffix }) {
  const wrapper = el('div', 'sdca__form-field');
  const labelEl = el('label', 'field__label', label);
  labelEl.htmlFor = id;
  input.id = id;
  input.classList.add('compact-input__field');
  const control = el('div', 'compact-input');
  control.append(input);
  if (suffix) control.append(el('span', 'compact-input__suffix', suffix));
  const error = el('span', 'field__error');
  error.id = `${id}-error`;
  error.setAttribute('aria-live', 'polite');
  input.setAttribute('aria-describedby', error.id);
  wrapper.append(labelEl, control, error);

  function showError(message) {
    control.classList.toggle('is-invalid', Boolean(message));
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    error.textContent = message || '';
  }

  input.addEventListener('input', () => showError(''));
  return { wrapper, input, showError };
}

/** Kafelek podsumowania: etykieta, wartość, notka. */
function createStat(label) {
  const root = el('div', 'sdca__stat');
  const value = el('span', 'sdca__stat-value', '—');
  const note = el('span', 'sdca__stat-note');
  root.append(el('span', 'sdca__stat-label', label), value, note);
  return {
    root,
    set(text, noteText = '', state = '') {
      value.textContent = text;
      note.textContent = noteText;
      root.className = `sdca__stat${state ? ` is-${state}` : ''}`;
    },
  };
}

/** Panel SDCA: podsumowanie, formularz dodawania/edycji i lista alokacji. */
function createSdcaPanel({ badge, title, config }) {
  const { budgetKey, storageKey, currency } = config;
  let editingId = null;       // id edytowanej alokacji
  let pendingDeleteId = null; // id alokacji czekającej na potwierdzenie usunięcia

  const panel = el('section', 'alloc sdca');

  // Nagłówek
  const header = el('div', 'alloc__header');
  const heading = el('h3', 'alloc__title');
  heading.append(el('span', 'alloc__badge', badge), title);
  const baseInfo = el('p', 'alloc__base');
  header.append(heading, baseInfo);

  // Podsumowanie
  const stats = el('div', 'sdca__stats');
  stats.setAttribute('aria-live', 'polite');
  const statBudget = createStat('Budżet SDCA');
  const statInvested = createStat('Zainwestowano');
  const statRemaining = createStat('Pozostało');
  stats.append(statBudget.root, statInvested.root, statRemaining.root);

  // Formularz: alokację podajesz procentem pozostałego budżetu ALBO kwotą do kupienia
  const MODE_KEY = 'ui:sdca:mode'; // wybrany sposób – zapis jak reszta danych (chmura)
  const currentMode = () => (Store.get(MODE_KEY) === 'amount' ? 'amount' : 'percent');
  const form = el('form', 'sdca__form');
  form.noValidate = true;
  const formTitle = el('h4', 'alloc__group-title', 'Dodaj alokację');

  const modeControl = createSegmented({
    label: 'Sposób podania alokacji',
    options: [{ id: 'percent', label: 'Procent (%)' }, { id: 'amount', label: `Kwotę (${currency})` }],
    onChange: (mode) => Store.set(MODE_KEY, mode),
  });
  const modeRow = el('div', 'sdca__mode');
  modeRow.append(el('span', 'field__label', 'Podaj:'), modeControl.root);

  // Tryb „procent”: wpisujesz %, wyliczana jest kwota do kupienia
  const percentField = createFormField({
    id: 'sdca-percent',
    label: '% alokacji',
    suffix: '%',
    input: Object.assign(el('input'), {
      type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, placeholder: 'np. 10',
    }),
  });
  // Tryb „kwota”: wpisujesz kwotę do kupienia, wyliczany jest % pozostałego budżetu
  const amountField = createFormField({
    id: 'sdca-amount',
    label: 'Kwota do kupienia',
    suffix: currency,
    input: Object.assign(el('input'), {
      type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, placeholder: 'np. 250',
    }),
  });
  const dateField = createFormField({
    id: 'sdca-date',
    label: 'Data alokacji',
    input: Object.assign(el('input'), { type: 'date', value: DateText.today() }),
  });

  // Wynik (tylko do odczytu): kwota do kupienia (tryb %) albo % pozostałego budżetu (tryb kwoty)
  const buyBox = el('div', 'sdca__form-field');
  const buyLabel = el('span', 'field__label', 'Kwota do kupienia');
  const buyControl = el('div', 'compact-input compact-input--readonly');
  const buyValue = el('output', 'sdca__buy-value', '—');
  buyValue.setAttribute('for', 'sdca-percent sdca-amount sdca-date');
  buyValue.setAttribute('aria-live', 'polite');
  const buySuffix = el('span', 'compact-input__suffix', currency);
  buyControl.append(buyValue, buySuffix);
  const buyNote = el('span', 'sdca__buy-note');
  buyBox.append(buyLabel, buyControl, buyNote);

  const fields = el('div', 'sdca__form-fields');
  fields.append(percentField.wrapper, amountField.wrapper, dateField.wrapper, buyBox);

  const submitButton = el('button', 'button', 'Dodaj alokację');
  submitButton.type = 'submit';
  const cancelButton = createButton('Anuluj edycję', 'button button--ghost', () => {
    exitEdit();
    render();
  });
  cancelButton.hidden = true;
  const status = el('span', 'alloc__actions-status');
  status.setAttribute('role', 'status');
  const formActions = el('div', 'sdca__form-actions');
  formActions.append(submitButton, cancelButton, status);
  form.append(formTitle, modeRow, fields, formActions);

  // Lista
  const listGroup = el('div', 'alloc__group');
  const list = el('div', 'sdca__list');
  listGroup.append(el('h4', 'alloc__group-title', 'Lista alokacji'), list);

  panel.append(header, stats, form, listGroup);

  // Przy edycji bez zmiany procentu i daty zachowujemy dokładną zapisaną kwotę
  let editOriginal = null; // { percentText, date, amount }
  // Błąd pola % wynikający z budżetu (brak / wyczerpany) – znika sam, gdy budżet się pojawi
  let budgetErrorShown = false;

  /** Pokazuje pola właściwe dla wybranego sposobu (procent / kwota). */
  function applyMode() {
    const mode = currentMode();
    modeControl.set(mode);
    percentField.wrapper.hidden = mode !== 'percent';
    amountField.wrapper.hidden = mode !== 'amount';
    buyLabel.textContent = mode === 'percent' ? 'Kwota do kupienia' : '% pozostałego budżetu';
    buySuffix.textContent = mode === 'percent' ? currency : '%';
    [percentField, amountField].forEach((field) => field.showError(''));
    budgetErrorShown = false;
    updatePreview();
  }

  /** Wylicza z formularza: pozostały budżet przed tą alokacją, kwotę i procent. */
  function computeDraft() {
    const mode = currentMode();
    const budget = Store.get(budgetKey);
    const date = dateField.input.value;
    const allocations = Store.get(storageKey);
    const existing = editingId
      ? SdcaCalc.normalizeAllocations(allocations).find((item) => item.id === editingId)
      : null;
    // Edycja bez zmiany daty: ta sama podstawa co w chwili dodania (zapamiętana), a nie obecny budżet
    const snapshot = existing ? SdcaCalc.allocationSnapshot(existing) : null;
    let remaining = null;
    if (SdcaCalc.isValidDate(date)) {
      remaining = snapshot && date === existing.date
        ? snapshot.remainingBefore
        : SdcaCalc.remainingBefore(allocations, budget, { date, createdAt: existing?.createdAt, excludeId: editingId });
    }

    if (mode === 'amount') {
      const amountResult = Money.parse(amountField.input.value);
      const amount = amountResult.ok ? amountResult.value : null;
      return { mode, budget, date, remaining, amountResult, amount, percent: SdcaCalc.percentFromAmount(amount, remaining) };
    }

    const percentResult = SdcaCalc.parseAllocationPercent(percentField.input.value);
    let amount = percentResult.ok ? SdcaCalc.amountFromRemaining(remaining, percentResult.value) : null;
    if (editOriginal && percentField.input.value === editOriginal.percentText && date === editOriginal.date) {
      amount = editOriginal.amount;
    }
    return { mode, budget, date, remaining, percentResult, amount, percent: percentResult.ok ? percentResult.value : null };
  }

  function updatePreview() {
    const draft = computeDraft();
    const { mode, budget, date, remaining } = draft;

    if (budgetErrorShown && budget !== null && (remaining === null || remaining > 0)) {
      percentField.showError('');
      budgetErrorShown = false;
    }

    if (mode === 'amount') {
      const { percent, amount } = draft;
      buyValue.textContent = percent === null ? '—' : Percent.format(percent);
      buyValue.className = `sdca__buy-value ${percent === null ? 'is-empty' : percent > 100 ? 'is-over' : 'is-percent'}`;
      if (budget === null) {
        buyNote.textContent = 'Brak budżetu SDCA – kwotę i tak możesz zapisać.';
      } else if (!SdcaCalc.isValidDate(date)) {
        buyNote.textContent = 'Wybierz datę alokacji.';
      } else if (remaining <= 0) {
        buyNote.textContent = 'Budżet SDCA jest już wyczerpany – kwotę i tak możesz zapisać.';
      } else if (amount !== null && percent !== null) {
        buyNote.textContent = `${formatAmount(amount, currency)} z pozostałych ${formatAmount(remaining, currency)}${percent > 100 ? ' – więcej niż zostało' : ''}`;
      } else {
        buyNote.textContent = `Pozostało do alokacji: ${formatAmount(remaining, currency)}`;
      }
      return;
    }

    const { percentResult, amount } = draft;
    buyValue.textContent = amount === null ? '—' : Money.format(amount); // waluta jest obok, jak w polach
    buyValue.className = `sdca__buy-value${amount === null ? ' is-empty' : ''}`;

    if (budget === null) {
      buyNote.textContent = 'Wpisz łączną wartość portfela, aby ustalić budżet SDCA.';
    } else if (!SdcaCalc.isValidDate(date)) {
      buyNote.textContent = 'Wybierz datę alokacji.';
    } else if (remaining <= 0) {
      buyNote.textContent = 'Budżet SDCA jest już wyczerpany.';
    } else if (percentResult.ok) {
      buyNote.textContent = `${Percent.format(percentResult.value)}% z pozostałych ${formatAmount(remaining, currency)}`;
    } else {
      buyNote.textContent = `% liczony od pozostałych ${formatAmount(remaining, currency)}`;
    }
  }

  percentField.input.addEventListener('input', updatePreview);
  amountField.input.addEventListener('input', updatePreview);
  dateField.input.addEventListener('input', updatePreview);
  dateField.input.addEventListener('change', updatePreview);

  function resetForm() {
    editOriginal = null;
    percentField.input.value = '';
    amountField.input.value = '';
    dateField.input.value = DateText.today();
    [percentField, amountField, dateField].forEach((field) => field.showError(''));
    budgetErrorShown = false;
    updatePreview();
  }

  function exitEdit() {
    editingId = null;
    formTitle.textContent = 'Dodaj alokację';
    submitButton.textContent = 'Dodaj alokację';
    cancelButton.hidden = true;
    resetForm();
  }

  function startEdit(entry) {
    editingId = entry.id;
    pendingDeleteId = null;
    const share = SdcaCalc.resolveShares(Store.get(storageKey), Store.get(budgetKey))[entry.id];
    const percentText = share && share.percent !== null ? Percent.toEditable(share.percent) : '';
    editOriginal = { percentText, date: entry.date, amount: entry.amount };
    percentField.input.value = percentText;
    amountField.input.value = Money.toEditable(entry.amount);
    dateField.input.value = entry.date;
    [percentField, amountField, dateField].forEach((field) => field.showError(''));
    formTitle.textContent = 'Edytuj alokację';
    submitButton.textContent = 'Zapisz zmiany';
    cancelButton.hidden = false;
    status.textContent = '';
    render();
    form.scrollIntoView({ block: 'nearest' });
    (currentMode() === 'amount' ? amountField : percentField).input.focus();
  }

  /** Sprawdzenie formularza w trybie „procent” – jak dotąd. */
  function validatePercentMode({ budget, date, remaining, percentResult, amount }) {
    const errors = {};
    if (!SdcaCalc.isValidDate(date)) errors.date = 'Wybierz poprawną datę.';
    if (!percentResult.ok) errors.percent = percentResult.error;
    else if (budget === null) errors.percent = 'Wpisz łączną wartość portfela, aby ustalić budżet SDCA.';
    else if (!errors.date && remaining <= 0) errors.percent = 'Budżet SDCA jest już wyczerpany – nie ma z czego alokować.';
    else if (!errors.date && amount === null) errors.percent = 'Ten procent daje 0,00 $ – wpisz większy.';
    budgetErrorShown = percentResult.ok && Boolean(errors.percent);
    const result = SdcaCalc.validateAllocation({ date, amount });
    if (!result.ok && !errors.date && !errors.percent) errors.percent = result.errors.amount;
    return { errors, result };
  }

  /** Sprawdzenie formularza w trybie „kwota”: wystarczy poprawna kwota i data (budżet nie jest wymagany). */
  function validateAmountMode({ date, amountResult, amount }) {
    const errors = {};
    if (!SdcaCalc.isValidDate(date)) errors.date = 'Wybierz poprawną datę.';
    if (!amountResult.ok) errors.amount = amountResult.error;
    else if (amount === null) errors.amount = 'Wpisz kwotę do kupienia.';
    const result = SdcaCalc.validateAllocation({ date, amount });
    if (!result.ok && !errors.date && !errors.amount) errors.amount = result.errors.amount;
    return { errors, result };
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const draft = computeDraft();
    const { mode, remaining, percent } = draft;
    const { errors, result } = mode === 'amount' ? validateAmountMode(draft) : validatePercentMode(draft);
    const inputField = mode === 'amount' ? amountField : percentField;
    const inputError = mode === 'amount' ? errors.amount : errors.percent;

    inputField.showError(inputError);
    dateField.showError(errors.date);
    if (inputError || errors.date) {
      (inputError ? inputField : dateField).input.focus();
      return;
    }

    const current = SdcaCalc.normalizeAllocations(Store.get(storageKey));
    const existing = editingId ? current.find((item) => item.id === editingId) : null;
    // Procent i podstawa zapamiętane na stałe; przy kwocie bez budżetu procentu nie da się policzyć (null)
    const snapshotFields = { percent, remainingBefore: remaining !== null && remaining > 0 ? remaining : null };
    const entry = existing
      ? { ...existing, ...result.value, ...snapshotFields, updatedAt: new Date().toISOString() }
      : { id: createAllocationId(), ...result.value, ...snapshotFields, createdAt: new Date().toISOString() };
    if (existing && (existing.amount !== entry.amount || existing.date !== entry.date)) {
      delete entry.btc; // zmieniona kwota lub data – cena zakupu BTC do ponownego pobrania
      delete entry.btcPrice;
    }

    status.textContent = existing
      ? 'Zapisano zmiany.'
      : `Dodano alokację – kup za ${formatAmount(entry.amount, currency)}.`;
    exitEdit();
    Store.set(storageKey, SdcaCalc.upsertAllocation(current, entry)); // Store odświeży panel
    inputField.input.focus();
  });

  /** Opis wiersza dla czytników ekranu, np. "05.03.2026 (4050,00 $)". */
  function rowName(entry) {
    return `${DateText.format(entry.date)} (${formatAmount(entry.amount, currency)})`;
  }

  function createRowActions(entry) {
    const box = el('div', 'sdca__actions');
    if (pendingDeleteId === entry.id) {
      const keep = createButton('Nie', 'button button--small button--ghost', () => {
        pendingDeleteId = null;
        render();
      });
      box.append(
        el('span', 'sdca__confirm', 'Usunąć?'),
        createButton('Tak, usuń', 'button button--small button--danger', () => {
          pendingDeleteId = null;
          if (editingId === entry.id) exitEdit();
          status.textContent = 'Usunięto alokację.';
          Store.set(storageKey, SdcaCalc.removeAllocation(Store.get(storageKey), entry.id));
        }),
        keep
      );
      setTimeout(() => keep.focus(), 0);
    } else {
      box.append(
        createButton('Edytuj', 'button button--small button--ghost', () => startEdit(entry), `Edytuj alokację z ${rowName(entry)}`),
        createButton('Usuń', 'button button--small button--ghost', () => {
          pendingDeleteId = entry.id;
          render();
        }, `Usuń alokację z ${rowName(entry)}`)
      );
    }
    return box;
  }

  /** Opis podstawy procentu, np. "z 9000,00 $" (budżet pozostały przed alokacją). */
  function shareBaseText({ remainingBefore }) {
    if (remainingBefore === null) return '';
    if (remainingBefore <= 0) return 'budżet był już wyczerpany';
    return `z ${formatAmount(remainingBefore, currency)}`;
  }

  /** Kwota zakupu + kupione BTC i ich wartość po cenie live. */
  function createAmountWithLive(entry) {
    const box = el('span', 'sdca__share');
    box.append(el('span', 'alloc__amount', formatAmount(entry.amount, currency)));
    const liveLine = el('span', 'sdca__live');
    if (entry.btc > 0) {
      const btcPrice = LivePrices.price(LiveCalc.SDCA_COIN_ID);
      const value = LiveCalc.liveValue(entry.btc, btcPrice);
      if (value !== null) {
        const change = gainSpan(value, entry.amount);
        liveLine.append(`${Quantity.format(entry.btc)} BTC · teraz ${formatAmount(value, currency)} `, ...(change ? [change] : []));
      } else {
        liveLine.textContent = `${Quantity.format(entry.btc)} BTC`;
      }
    } else if (LivePrices.fresh()) {
      liveLine.textContent = 'pobieram cenę BTC z dnia zakupu…';
    }
    box.append(liveLine);
    return box;
  }

  function createRow(entry, share) {
    const row = el('div', `sdca__row${entry.id === editingId ? ' is-editing' : ''}`);
    const { percent } = share;
    const shareCell = el('span', 'sdca__share');
    shareCell.append(
      el('span', `sdca__percent${percent !== null && percent > 100 ? ' is-over' : ''}`, percent === null ? '—' : `${Percent.format(percent)}%`),
      el('span', 'sdca__percent-base', shareBaseText(share))
    );
    row.append(
      createAllocationCell('date', 'Data', el('span', null, DateText.format(entry.date))),
      createAllocationCell('percent', '% pozostałego budżetu', shareCell),
      createAllocationCell('amount', 'Kwota', createAmountWithLive(entry)),
      createAllocationCell('actions', null, createRowActions(entry))
    );
    return row;
  }

  function renderSummary(budget) {
    const summary = SdcaCalc.summarizeAllocations(Store.get(storageKey), budget);

    if (budget === null) {
      baseInfo.textContent = 'Wpisz łączną wartość portfela, aby ustalić budżet SDCA.';
    } else {
      baseInfo.replaceChildren(
        'Budżet: wartość SDCA ',
        el('strong', null, formatAmount(budget, currency)),
        '. Procent każdej alokacji to budżet pozostały w chwili jej dodania – zapamiętany na stałe.'
      );
    }

    statBudget.set(
      budget === null ? '—' : formatAmount(budget, currency),
      budget === 0 ? 'Budżet wynosi 0, więc procentów nie da się obliczyć.' : `${Percent.format(currentSplit().sdcaPercent)}% łącznej wartości portfela`
    );
    statInvested.set(
      formatAmount(summary.invested, currency),
      summary.usedPercent === null
        ? pluralAllocations(summary.count)
        : `${Percent.format(summary.usedPercent)}% budżetu · ${pluralAllocations(summary.count)}`
    );

    if (summary.remaining === null) {
      statRemaining.set('—', 'Brak budżetu do porównania.');
    } else if (summary.overBudget) {
      statRemaining.set(
        formatAmount(summary.remaining, currency),
        `Przekroczono budżet o ${formatAmount(-summary.remaining, currency)}.`,
        'over'
      );
    } else {
      statRemaining.set(formatAmount(summary.remaining, currency));
    }
  }

  function renderList(budget) {
    const items = SdcaCalc.sortAllocations(Store.get(storageKey));
    const shares = SdcaCalc.resolveShares(items, budget); // zapamiętane w chwili alokacji
    if (editingId && !items.some((item) => item.id === editingId)) exitEdit(); // usunięta na innym urządzeniu

    if (items.length === 0) {
      list.replaceChildren(el('p', 'sdca__empty', 'Nie dodano jeszcze żadnej alokacji. Użyj formularza powyżej.'));
      return;
    }

    const head = el('div', 'sdca__head');
    head.setAttribute('aria-hidden', 'true');
    ['Data', '% pozostałości', 'Kwota', ''].forEach((text) => head.append(el('span', null, text)));
    list.replaceChildren(head, ...items.map((item) => createRow(item, shares[item.id])));
  }

  function render() {
    renderSummary(Store.get(budgetKey));
    renderList(Store.get(budgetKey));
    updatePreview(); // pozostały budżet mógł się zmienić
  }

  Store.onChange((key) => {
    if (key === budgetKey || key === storageKey || key === PORTFOLIO_SPLIT.storageKey) render();
    if (key === 'ui:sdca:mode') applyMode();
  });
  LivePrices.onChange(() => render());
  render();
  applyMode(); // pokaż pola wybranego sposobu (procent / kwota)
  return panel;
}

/* =========================================================
   E4. KOMPONENT: WYNIKI PORTFELA (wykres)
       Rysowanie w SVG – obliczenia są w pliku performance-calc.js
   ========================================================= */
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, className) {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, String(value)));
  if (className) node.setAttribute('class', className);
  return node;
}

const AxisNumber = {
  compact: new Intl.NumberFormat(CONFIG.locale, { notation: 'compact', maximumFractionDigits: 1 }),
  full: new Intl.NumberFormat(CONFIG.locale, { maximumFractionDigits: 0 }),
  small: new Intl.NumberFormat(CONFIG.locale, { maximumFractionDigits: 2 }),

  /** Podpis osi Y: w całości poniżej 10 000, skrótem powyżej (np. „12,5 tys.”). */
  format(value, axisMax) {
    if (axisMax >= 10000) return this.compact.format(value);
    return (axisMax < 10 ? this.small : this.full).format(value);
  },
};

const AxisDate = {
  short: new Intl.DateTimeFormat(CONFIG.locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }),
  long: new Intl.DateTimeFormat(CONFIG.locale, { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' }),
  format(time, spanDays) {
    return (spanDays > 300 ? this.long : this.short).format(new Date(time));
  },
};

/** Grupa przycisków „jeden z wielu” (np. zakres czasu). */
function createSegmented({ label, options, onChange }) {
  const group = el('div', 'segmented');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  const buttons = options.map((option) => {
    const button = createButton(option.label, 'segmented__option', () => onChange(option.id));
    button.dataset.value = option.id;
    return button;
  });
  group.append(...buttons);
  return {
    root: group,
    set(value) {
      buttons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.value === value)));
    },
  };
}

/** Panel „Wyniki portfela”: przełączniki, podsumowanie zmiany, wykres liniowy i tabela. */
function createPerformancePanel({ title, config }) {
  const { storageKey, currency } = config;
  const seriesKey = 'ui:perf:series'; // wybór serii i zakresu też zapisuje się w chmurze
  const rangeKey = 'ui:perf:range';
  const seriesLabel = (id) => config.series.find((item) => item.id === id).label;
  const currentSeries = () => (config.series.some((item) => item.id === Store.get(seriesKey)) ? Store.get(seriesKey) : 'total');
  const currentRange = () => (config.ranges.some((item) => item.id === Store.get(rangeKey)) ? Store.get(rangeKey) : 'all');

  const panel = el('section', 'alloc perf');

  // Nagłówek
  const header = el('div', 'alloc__header');
  header.append(
    el('h3', 'alloc__title', title),
    el('p', 'alloc__base', 'Portfolio performance: wartość w czasie – z cen live CoinGecko, gdy są dostępne. Jeden punkt na dzień, aktualizowany przy każdej zmianie.')
  );

  // Przełączniki: seria i zakres
  const seriesControl = createSegmented({
    label: 'Seria na wykresie',
    options: config.series,
    onChange: (id) => Store.set(seriesKey, id),
  });
  const rangeControl = createSegmented({
    label: 'Zakres czasu',
    options: config.ranges,
    onChange: (id) => Store.set(rangeKey, id),
  });
  const controls = el('div', 'perf__controls');
  controls.append(seriesControl.root, rangeControl.root);

  // Podsumowanie
  const summaryBox = el('div', 'perf__summary');
  const summaryLabel = el('span', 'sdca__stat-label');
  const summaryValue = el('span', 'perf__value', '—');
  const summaryChange = el('span', 'perf__change');
  summaryBox.append(summaryLabel, summaryValue, summaryChange);

  // Wykres
  const chart = el('div', 'perf__chart');
  chart.tabIndex = 0;
  chart.setAttribute('role', 'group');
  const svg = svgEl('svg', { role: 'presentation', focusable: 'false' });
  const tooltip = el('div', 'perf__tooltip');
  tooltip.hidden = true;
  chart.append(svg, tooltip);
  const note = el('p', 'perf__note');

  // Tabela (dostęp do wszystkich wartości bez najeżdżania)
  const tableWrap = el('details', 'perf__table-wrap');
  const tableBody = el('tbody');
  const table = el('table', 'perf__table');
  const thead = el('thead');
  const headRow = el('tr');
  ['Data', ...config.series.map((item) => item.label)].forEach((text) => headRow.append(el('th', null, text)));
  thead.append(headRow);
  table.append(thead, tableBody);
  const tableScroll = el('div', 'perf__table-scroll');
  tableScroll.append(table);
  tableWrap.append(el('summary', null, 'Pokaż dane w tabeli'), tableScroll);

  panel.append(header, controls, summaryBox, chart, note, tableWrap);

  let rangePoints = [];  // punkty historii z zakresu (wszystkie serie)
  let points = [];       // punkty wybranej serii: { date, time, value }
  let geometry = null;   // skale i wymiary ostatniego rysunku
  let activeIndex = null;

  function renderSummary(seriesId, rangeId) {
    const rangeName = config.ranges.find((item) => item.id === rangeId).label.toLowerCase();
    summaryLabel.textContent = `${seriesLabel(seriesId)} · ${rangeName}`;
    const summary = PerformanceCalc.summarizeChange(points);
    summaryChange.className = 'perf__change';

    if (!summary) {
      summaryValue.textContent = '—';
      summaryChange.textContent = '';
      return;
    }
    summaryValue.textContent = formatAmount(summary.last, currency);
    if (points.length < 2) {
      summaryChange.textContent = 'Zmiana pojawi się, gdy będą dane z co najmniej 2 dni.';
      return;
    }
    const percent = summary.changePercent === null ? '' : ` (${summary.changePercent > 0 ? '+' : ''}${Percent.format(summary.changePercent)}%)`;
    const since = ` od ${DateText.format(summary.firstDate)}`;
    if (summary.change > 0) {
      summaryChange.classList.add('is-up');
      summaryChange.textContent = `▲ +${formatAmount(summary.change, currency)}${percent}${since}`;
    } else if (summary.change < 0) {
      summaryChange.classList.add('is-down');
      summaryChange.textContent = `▼ ${formatAmount(summary.change, currency)}${percent}${since}`;
    } else {
      summaryChange.textContent = `Bez zmian${since}`;
    }
  }

  function renderTable() {
    const rows = [...rangePoints].reverse().map((point) => {
      const row = el('tr');
      row.append(el('td', null, DateText.format(point.date)));
      config.series.forEach((item) => {
        row.append(el('td', null, point[item.id] === null ? '—' : formatAmount(point[item.id], currency)));
      });
      return row;
    });
    tableBody.replaceChildren(...rows);
    tableWrap.hidden = rows.length === 0;
  }

  function renderChart() {
    svg.replaceChildren();
    geometry = null;
    hideTooltip();

    const hasHistory = PerformanceCalc.normalizeHistory(Store.get(storageKey)).length > 0;
    if (points.length === 0) {
      chart.hidden = true;
      note.textContent = hasHistory
        ? 'Brak danych w wybranym okresie.'
        : 'Brak danych. Wpisz łączną wartość portfela – od dziś każdy dzień ze zmianą zapisze punkt na wykresie.';
      return;
    }
    chart.hidden = false;
    note.textContent = points.length === 1
      ? `Na razie jest 1 punkt (${DateText.format(points[0].date)}). Linia pojawi się, gdy będą dane z co najmniej 2 dni.`
      : '';

    const width = Math.max(chart.clientWidth || 640, 260);
    const height = width < 520 ? 200 : 240;
    const margin = { top: 12, right: 14, bottom: 26, left: 58 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);

    const values = points.map((point) => point.value);
    const ticks = PerformanceCalc.niceTicks(Math.min(...values), Math.max(...values));
    const yMin = ticks[0];
    const yMax = ticks[ticks.length - 1];
    const tMin = points[0].time;
    const tMax = points[points.length - 1].time;
    const x = (time) => (tMax === tMin ? margin.left + innerW / 2 : margin.left + ((time - tMin) / (tMax - tMin)) * innerW);
    const y = (value) => margin.top + (1 - (value - yMin) / (yMax - yMin || 1)) * innerH;

    // Siatka i podpisy osi Y (waluta w podpisie wykresu)
    ticks.forEach((tick) => {
      const ty = Math.round(y(tick)) + 0.5;
      svg.append(svgEl('line', { x1: margin.left, x2: width - margin.right, y1: ty, y2: ty }, 'perf__grid'));
      const label = svgEl('text', { x: margin.left - 8, y: ty, 'text-anchor': 'end', 'dominant-baseline': 'middle' }, 'perf__tick');
      label.textContent = `${AxisNumber.format(tick, yMax)} ${currency}`;
      svg.append(label);
    });

    // Podpisy osi X: kilka równomiernie rozłożonych dat
    const spanDays = (tMax - tMin) / 86400000;
    const labelCount = tMax === tMin ? 1 : Math.max(2, Math.min(5, Math.floor(innerW / 90), Math.round(spanDays) + 1));
    for (let i = 0; i < labelCount; i += 1) {
      const time = labelCount === 1 ? tMin : tMin + ((tMax - tMin) * i) / (labelCount - 1);
      const anchor = labelCount === 1 ? 'middle' : i === 0 ? 'start' : i === labelCount - 1 ? 'end' : 'middle';
      const label = svgEl('text', { x: x(time), y: height - 6, 'text-anchor': anchor }, 'perf__tick');
      label.textContent = AxisDate.format(time, spanDays);
      svg.append(label);
    }

    // Obszar i linia
    const coords = points.map((point) => [x(point.time), y(point.value)]);
    if (coords.length > 1) {
      const line = coords.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
      const bottom = (margin.top + innerH).toFixed(1);
      svg.append(svgEl('path', { d: `${line} L${coords[coords.length - 1][0].toFixed(1)},${bottom} L${coords[0][0].toFixed(1)},${bottom} Z` }, 'perf__area'));
      svg.append(svgEl('path', { d: line }, 'perf__line'));
    }
    const [lastX, lastY] = coords[coords.length - 1];
    svg.append(svgEl('circle', { cx: lastX, cy: lastY, r: 4 }, 'perf__dot'));

    // Warstwa interakcji: celownik + kropka + obszar trafienia
    const crosshair = svgEl('line', { y1: margin.top, y2: margin.top + innerH, visibility: 'hidden' }, 'perf__crosshair');
    const focusDot = svgEl('circle', { r: 5, visibility: 'hidden' }, 'perf__dot');
    const hit = svgEl('rect', { x: margin.left, y: 0, width: innerW, height: margin.top + innerH }, 'perf__hit');
    svg.append(crosshair, focusDot, hit);

    geometry = { x, y, width, margin, crosshair, focusDot, coords };
    hit.addEventListener('pointermove', (event) => {
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * width;
      showPoint(nearestIndex(px));
    });
    hit.addEventListener('pointerleave', () => {
      if (document.activeElement !== chart) hideTooltip();
    });
  }

  function nearestIndex(px) {
    let best = 0;
    geometry.coords.forEach(([cx], i) => {
      if (Math.abs(cx - px) < Math.abs(geometry.coords[best][0] - px)) best = i;
    });
    return best;
  }

  function showPoint(index) {
    if (!geometry || index === null || !points[index]) return;
    activeIndex = index;
    const [cx, cy] = geometry.coords[index];
    geometry.crosshair.setAttribute('x1', cx);
    geometry.crosshair.setAttribute('x2', cx);
    geometry.crosshair.setAttribute('visibility', 'visible');
    geometry.focusDot.setAttribute('cx', cx);
    geometry.focusDot.setAttribute('cy', cy);
    geometry.focusDot.setAttribute('visibility', 'visible');

    // Jeden podgląd, wszystkie serie z tego dnia (wybrana seria wyróżniona)
    const point = points[index];
    const full = rangePoints.find((item) => item.date === point.date);
    const selected = currentSeries();
    const rows = config.series.map((item) => {
      const row = el('div', `perf__tooltip-row${item.id === selected ? ' is-active' : ''}`);
      const value = full && full[item.id] !== null ? formatAmount(full[item.id], currency) : '—';
      row.append(el('span', 'perf__tooltip-key'), el('span', 'perf__tooltip-value', value), el('span', 'perf__tooltip-label', item.label));
      return row;
    });
    tooltip.replaceChildren(el('div', 'perf__tooltip-date', DateText.format(point.date)), ...rows);
    tooltip.hidden = false;

    const scale = chart.clientWidth / geometry.width || 1;
    const tipWidth = tooltip.offsetWidth;
    let left = cx * scale + 12;
    if (left + tipWidth > chart.clientWidth) left = cx * scale - tipWidth - 12;
    tooltip.style.left = `${Math.max(0, left)}px`;
    chart.setAttribute('aria-label', `${seriesLabel(selected)} ${DateText.format(point.date)}: ${formatAmount(point.value, currency)}`);
  }

  function hideTooltip() {
    activeIndex = null;
    tooltip.hidden = true;
    if (geometry) {
      geometry.crosshair.setAttribute('visibility', 'hidden');
      geometry.focusDot.setAttribute('visibility', 'hidden');
    }
  }

  // Klawiatura: strzałki przesuwają celownik po punktach
  chart.addEventListener('keydown', (event) => {
    if (!points.length) return;
    const last = points.length - 1;
    const current = activeIndex === null ? last : activeIndex;
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    showPoint(Math.min(last, Math.max(0, next)));
  });
  chart.addEventListener('focus', () => showPoint(activeIndex === null ? points.length - 1 : activeIndex));
  chart.addEventListener('blur', hideTooltip);

  function draw() {
    const seriesId = currentSeries();
    const rangeId = currentRange();
    seriesControl.set(seriesId);
    rangeControl.set(rangeId);
    rangePoints = PerformanceCalc.filterByRange(Store.get(storageKey), rangeId, DateText.today());
    points = PerformanceCalc.seriesPoints(rangePoints, seriesId);
    chart.setAttribute('aria-label', `Wykres: ${seriesLabel(seriesId)}. Strzałki pokazują wartości z kolejnych dni.`);
    renderSummary(seriesId, rangeId);
    renderTable();
    renderChart();
  }

  Store.onChange((key) => {
    if (key === storageKey || key === seriesKey || key === rangeKey) draw();
  });
  if (typeof ResizeObserver === 'function') {
    let frame = null;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(renderChart);
    }).observe(chart);
  }
  draw();
  return panel;
}

/* =========================================================
   E5. KOMPONENT: WARTOŚĆ LIVE (ceny CoinGecko)
   ========================================================= */
const UpdatedTime = new Intl.DateTimeFormat(CONFIG.locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Wartość live całego portfela:
 *   RSPS – pozycje po cenie live (ilość × cena), CASH i pozycje bez ceny po wpisanej wartości,
 *   SDCA – kupione BTC × cena BTC + niezainwestowana gotówka z budżetu SDCA.
 */
function computeLiveTotals() {
  const prefix = RSPS_ALLOCATION.storagePrefix;
  const items = RSPS_ALLOCATION.groups.flatMap((group) => group.items).map((name) => {
    const keys = allocationKeys(prefix, name);
    return { name, current: Store.get(keys.current), holding: Store.get(keys.holding) };
  });
  const prices = LivePrices.usable() ? LivePrices.prices : {};
  const rsps = LiveCalc.rspsLive(items, prices);
  const rspsCostCents = items.reduce((sum, item) => {
    const row = rsps.rows[item.name];
    if (row.live === null) return sum;
    const cost = row.source === 'live' ? item.holding.basis : row.live;
    return sum + Math.round(cost * 100);
  }, 0);
  const sdca = LiveCalc.sdcaLive(
    SdcaCalc.normalizeAllocations(Store.get(SDCA_ALLOCATIONS.storageKey)),
    prices[LiveCalc.SDCA_COIN_ID] ?? null,
    Store.get(SDCA_ALLOCATIONS.budgetKey)
  );
  return {
    rsps,
    rspsCost: rspsCostCents / 100,
    sdca,
    total: (Math.round(rsps.total * 100) + Math.round(sdca.total * 100)) / 100,
    hasLive: rsps.liveCount > 0 || sdca.priced > 0,
  };
}

function pluralPositions(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (count === 1) return '1 pozycja';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} pozycje`;
  return `${count} pozycji`;
}

function createLivePanel({ title, config }) {
  const panel = el('section', 'alloc live');
  const header = el('div', 'alloc__header');
  const status = el('p', 'alloc__base');
  status.setAttribute('role', 'status');
  header.append(el('h3', 'alloc__title', title), status);

  const message = el('p', 'live__message');
  const refreshButton = createButton('Odśwież ceny', 'button', () => LivePrices.refresh());
  const actions = el('div', 'live__actions');
  actions.append(refreshButton);

  const stats = el('div', 'sdca__stats');
  const statTotal = createStat('Portfel live');
  const statRsps = createStat('RSPS live');
  const statSdca = createStat('SDCA live');
  const statBtc = createStat('Cena BTC');
  stats.append(statTotal.root, statRsps.root, statSdca.root, statBtc.root);

  panel.append(header, message, stats, actions);

  function gainNote(value, cost, suffix) {
    const g = LiveCalc.gain(value, cost);
    if (!g || g.changePercent === null || g.change === 0) return { text: suffix.replace(/^· /, ''), state: '' };
    const sign = g.change > 0 ? '+' : '';
    return {
      text: `${g.change > 0 ? '▲' : '▼'} ${sign}${formatAmount(g.change, config.currency)} (${sign}${Percent.format(g.changePercent)}%) ${suffix}`,
      state: g.change > 0 ? 'up' : 'down',
    };
  }

  function render() {
    const st = LivePrices.state;
    const when = LivePrices.updatedAt ? UpdatedTime.format(new Date(LivePrices.updatedAt)) : null;
    const statusText = {
      off: when ? `Ostatnie ceny z CoinGecko: ${when}. Odświeżanie działa na stronie w Claude.` : 'Ceny live działają na stronie w Claude z połączonym konektorem CoinGecko.',
      connecting: 'Łączenie z CoinGecko…',
      live: `Ceny z CoinGecko · aktualizacja ${when} · odświeżanie co ${Math.round(config.refreshMs / 60000)} min`,
      stale: `Ostatnie ceny z CoinGecko: ${when}.`,
      error: when && LivePrices.usable() ? `Ostatnie ceny z CoinGecko: ${when}.` : 'Brak cen live.',
    }[st];
    status.textContent = statusText;
    message.textContent = LivePrices.errorCode ? LIVE_MESSAGES[LivePrices.errorCode] || LIVE_MESSAGES.upstream_error : '';
    refreshButton.hidden = st === 'off';
    refreshButton.disabled = st === 'connecting';
    refreshButton.textContent = LIVE_CONSENT_CODES.includes(LivePrices.errorCode) ? 'Zezwól na ceny z CoinGecko' : 'Odśwież ceny';

    const totals = computeLiveTotals();
    const usable = LivePrices.usable();
    const enteredTotal = Store.get(PORTFOLIO_SPLIT.totalKey);
    statTotal.set(
      formatAmount(totals.total, config.currency),
      enteredTotal === null ? 'RSPS + SDCA' : `RSPS + SDCA · wpisana łączna wartość: ${formatAmount(enteredTotal, config.currency)}`
    );

    const rspsNote = gainNote(totals.rsps.total, totals.rspsCost,
      `· ${pluralPositions(totals.rsps.liveCount)} po cenach live`);
    statRsps.set(formatAmount(totals.rsps.total, config.currency), usable ? rspsNote.text : 'po wpisanych wartościach', usable ? rspsNote.state : '');

    const sdcaParts = `${Quantity.format(totals.sdca.btc)} BTC + ${formatAmount(totals.sdca.cash, config.currency)} gotówki`;
    const sdcaNote = gainNote(totals.sdca.holdings, totals.sdca.invested, `· ${sdcaParts}`);
    statSdca.set(formatAmount(totals.sdca.total, config.currency), usable ? sdcaNote.text : sdcaParts, usable ? sdcaNote.state : '');

    const btcPrice = LivePrices.price(LiveCalc.SDCA_COIN_ID);
    statBtc.set(btcPrice === null ? '—' : formatAmount(btcPrice, config.currency), usable ? 'CoinGecko' : 'brak ceny');
  }

  LivePrices.onChange(render);
  Store.onChange(render);
  render();
  return panel;
}

/* =========================================================
   E6. KOMPONENT: LISTA ZADAŃ (zakładka „Lista zadań”)
       Tylko wyświetlanie – obliczenia są w pliku tasks-calc.js
   ========================================================= */
const TASKS = {
  storageKey: 'tasks', // zadania – zapis jak reszta danych (przeglądarka + chmura)
};

function createTaskId() {
  return `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function pluralTasks(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (count === 1) return '1 zadanie';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} zadania`;
  return `${count} zadań`;
}

const MonthTitle = new Intl.DateTimeFormat(CONFIG.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const LongDate = new Intl.DateTimeFormat(CONFIG.locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const WEEKDAYS = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So', 'Nd'];
const CALENDAR_TASKS_PER_DAY = 3; // więcej zadań w dniu – przycisk „+N więcej”

function longDate(isoDate) {
  return LongDate.format(new Date(`${isoDate}T00:00:00Z`));
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Przycisk zadania w kalendarzu: godzina (jeśli jest) + nazwa, kolor wg stanu terminu. */
function createCalendarTaskButton(task, time, today, onOpenTask) {
  const state = TasksCalc.deadlineParts(task.deadline) ? TasksCalc.deadlineStatus(task, today) : (task.done ? 'done' : 'upcoming');
  const label = `${task.title}${time ? `, ${time}` : ''}${task.done ? ', wykonane' : state === 'overdue' ? ', po terminie' : ''}`;
  const button = createButton('', `cal__task is-${state}`, () => onOpenTask(task.id), label);
  if (time) button.append(el('span', 'cal__time', time));
  button.append(el('span', 'cal__title', task.title));
  return button;
}

/** Kalendarz miesięczny z zadaniami w dniach ich terminu. */
function createTaskCalendar({ onOpenTask, onOpenDay }) {
  const now = DateText.today();
  let view = { year: Number(now.slice(0, 4)), month: Number(now.slice(5, 7)) - 1 };
  let last = { tasks: [], today: now };

  const root = el('section', 'cal');
  root.setAttribute('aria-label', 'Kalendarz zadań');

  const header = el('div', 'cal__header');
  const monthLabel = el('span', 'cal__month');
  monthLabel.setAttribute('aria-live', 'polite');
  const nav = el('div', 'cal__nav');
  nav.append(
    createButton('‹', 'button button--small button--ghost', () => go(-1), 'Poprzedni miesiąc'),
    monthLabel,
    createButton('›', 'button button--small button--ghost', () => go(1), 'Następny miesiąc'),
    createButton('Dziś', 'button button--small button--ghost', () => {
      const today = DateText.today();
      view = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 };
      render();
    })
  );
  header.append(el('h3', 'alloc__group-title', 'Kalendarz'), nav);

  const weekdays = el('div', 'cal__weekdays');
  weekdays.setAttribute('aria-hidden', 'true');
  WEEKDAYS.forEach((day) => weekdays.append(el('span', null, day)));
  const grid = el('div', 'cal__grid');

  const undated = el('div', 'cal__undated');
  const undatedTitle = el('h4', 'alloc__group-title');
  const undatedList = el('ul', 'cal__tasks');
  undated.append(undatedTitle, undatedList);

  root.append(header, weekdays, grid, undated);

  function go(delta) {
    view = TasksCalc.shiftMonth(view, delta);
    render();
  }

  function createCell({ date, inMonth }, items, today) {
    const classes = ['cal__cell'];
    if (!inMonth) classes.push('is-other');
    if (date === today) classes.push('is-today');
    if (items.length) classes.push('has-tasks');
    const cell = el('div', classes.join(' '));
    const label = `${longDate(date)}${items.length ? `, ${pluralTasks(items.length)}` : ''}`;
    const day = String(Number(date.slice(8)));
    cell.append(items.length
      ? createButton(day, 'cal__date', () => onOpenDay(date), `${label} – pokaż listę`)
      : Object.assign(el('span', 'cal__date', day), { title: label }));

    if (items.length) {
      const list = el('ul', 'cal__tasks');
      items.slice(0, CALENDAR_TASKS_PER_DAY).forEach(({ task, time }) => {
        const li = el('li');
        li.append(createCalendarTaskButton(task, time, today, onOpenTask));
        list.append(li);
      });
      cell.append(list);
      if (items.length > CALENDAR_TASKS_PER_DAY) {
        cell.append(createButton(`+${items.length - CALENDAR_TASKS_PER_DAY} więcej`, 'cal__more', () => onOpenDay(date), `${label} – pokaż wszystkie`));
      }
    }
    return cell;
  }

  function render(tasks = last.tasks, today = last.today) {
    last = { tasks, today };
    const { byDate, undated: undatedTasks } = TasksCalc.calendarTasks(tasks);
    monthLabel.textContent = capitalize(MonthTitle.format(new Date(Date.UTC(view.year, view.month, 1))));
    grid.replaceChildren(...TasksCalc.monthGrid(view.year, view.month).flat()
      .map((day) => createCell(day, byDate[day.date] || [], today)));

    undated.hidden = undatedTasks.length === 0;
    undatedTitle.textContent = `Bez terminu (${undatedTasks.length})`;
    undatedList.replaceChildren(...undatedTasks.map((task) => {
      const li = el('li');
      li.append(createCalendarTaskButton(task, null, today, onOpenTask));
      return li;
    }));
  }

  return { root, render };
}

/** Wspólne zamykanie okien: przycisk, kliknięcie poza oknem (tło) i Esc (wbudowane w <dialog>). */
function setupDialog(dialog, onClose) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close(); // kliknięcie w tło – poza zawartością okna
  });
  dialog.addEventListener('close', onClose);
  document.body.append(dialog);
}

function showDialog(dialog) {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

/** Powiększone zadanie: nazwa, termin, stan i opis (z dodawaniem / edycją opisu). */
function createTaskDialog() {
  const { storageKey } = TASKS;
  let taskId = null;
  let editing = false;

  const dialog = el('dialog', 'dialog task-dialog');
  dialog.setAttribute('aria-labelledby', 'task-dialog-title');
  const box = el('div', 'dialog__form');

  const head = el('div', 'task-dialog__head');
  const title = el('h3', 'dialog__title');
  title.id = 'task-dialog-title';
  head.append(title, createButton('✕', 'button button--small button--ghost', () => dialog.close(), 'Zamknij'));

  const meta = el('p', 'task-dialog__meta');
  const descriptionLabel = el('span', 'dialog__label', 'Opis');
  const description = el('div', 'task-dialog__description');

  const editor = el('div', 'task-dialog__editor');
  const editorLabel = el('label', 'dialog__label', 'Opis zadania');
  editorLabel.htmlFor = 'task-dialog-description';
  const textarea = Object.assign(el('textarea', 'dialog__textarea'), {
    id: 'task-dialog-description', rows: 6, maxLength: TasksCalc.DESCRIPTION_MAX_LENGTH, placeholder: 'Szczegóły zadania…',
  });
  const error = el('span', 'field__error');
  error.setAttribute('aria-live', 'polite');
  editor.append(editorLabel, textarea, error);

  const status = el('span', 'alloc__actions-status');
  status.setAttribute('role', 'status');
  const editButton = createButton('Dodaj opis', 'button', () => setEditing(true));
  const saveButton = createButton('Zapisz opis', 'button', save);
  const cancelButton = createButton('Anuluj', 'button button--ghost', () => setEditing(false));
  const closeButton = createButton('Zamknij', 'button button--ghost', () => dialog.close());
  const actions = el('div', 'dialog__actions');
  actions.append(status, editButton, saveButton, cancelButton, closeButton);

  box.append(head, meta, descriptionLabel, description, editor, actions);
  dialog.append(box);
  setupDialog(dialog, () => {
    taskId = null;
    setEditing(false);
  });

  function currentTask() {
    return TasksCalc.usableTasks(Store.get(storageKey)).find((task) => task.id === taskId) || null;
  }

  function setEditing(value) {
    editing = value;
    editor.hidden = !value;
    description.hidden = value;
    descriptionLabel.hidden = value;
    editButton.hidden = value;
    saveButton.hidden = !value;
    cancelButton.hidden = !value;
    error.textContent = '';
    if (value) {
      const task = currentTask();
      textarea.value = task ? TasksCalc.taskDescription(task) : '';
      status.textContent = '';
      textarea.focus();
    }
  }

  function render() {
    const task = currentTask();
    if (!task) {
      dialog.close(); // usunięte (np. na innym urządzeniu)
      return;
    }
    const today = DateText.today();
    title.textContent = task.title;

    const parts = TasksCalc.deadlineParts(task.deadline);
    const state = parts ? TasksCalc.deadlineStatus(task, today) : null;
    meta.className = `task-dialog__meta${state ? ` is-${state}` : ''}`;
    const chip = task.done ? 'wykonane'
      : state ? `${{ overdue: '⚠ ', today: '● ' }[state] || ''}${TasksCalc.relativeLabel(task.deadline, today)}` : null;
    meta.replaceChildren(
      el('span', null, parts ? `Termin: ${DateText.format(parts.date)}${parts.time ? `, ${parts.time}` : ''}` : 'Bez terminu'),
      ...(chip ? [el('span', 'task__chip', chip)] : [])
    );

    const text = TasksCalc.taskDescription(task);
    description.textContent = text || 'Brak opisu.';
    description.classList.toggle('is-empty', !text);
    editButton.textContent = text ? 'Edytuj opis' : 'Dodaj opis';
  }

  function save() {
    const result = TasksCalc.normalizeDescription(textarea.value);
    if (!result.ok) {
      error.textContent = result.error;
      textarea.focus();
      return;
    }
    Store.set(storageKey, TasksCalc.setDescription(Store.get(storageKey), taskId, result.value, new Date().toISOString()));
    setEditing(false);
    status.textContent = result.value ? 'Zapisano opis.' : 'Usunięto opis.';
    render();
    editButton.focus();
  }

  return {
    open(id) {
      taskId = id;
      status.textContent = '';
      setEditing(false);
      render();
      showDialog(dialog);
      closeButton.focus();
    },
    /** Po zmianie danych: odśwież widok okna (bez przerywania edycji opisu). */
    refresh() {
      if (!dialog.open || taskId === null) return;
      if (!currentTask()) dialog.close();
      else if (!editing) render();
    },
  };
}

/** Lista zadań z jednego dnia (gdy w dniu jest ich więcej albo na małym ekranie). */
function createDayDialog({ onOpenTask }) {
  let date = null;
  const dialog = el('dialog', 'dialog task-dialog');
  dialog.setAttribute('aria-labelledby', 'day-dialog-title');
  const box = el('div', 'dialog__form');
  const head = el('div', 'task-dialog__head');
  const title = el('h3', 'dialog__title');
  title.id = 'day-dialog-title';
  head.append(title, createButton('✕', 'button button--small button--ghost', () => dialog.close(), 'Zamknij'));
  const list = el('ul', 'day-dialog__list');
  const empty = el('p', 'tasks__empty', 'Brak zadań w tym dniu.');
  const actions = el('div', 'dialog__actions');
  actions.append(createButton('Zamknij', 'button button--ghost', () => dialog.close()));
  box.append(head, list, empty, actions);
  dialog.append(box);
  setupDialog(dialog, () => {
    date = null;
  });

  function render() {
    const today = DateText.today();
    const items = TasksCalc.calendarTasks(Store.get(TASKS.storageKey)).byDate[date] || [];
    title.textContent = `Zadania – ${longDate(date)}`;
    empty.hidden = items.length > 0;
    list.replaceChildren(...items.map(({ task, time }) => {
      const li = el('li');
      li.append(createCalendarTaskButton(task, time, today, (id) => {
        dialog.close();
        onOpenTask(id);
      }));
      return li;
    }));
  }

  return {
    open(isoDate) {
      date = isoDate;
      render();
      showDialog(dialog);
    },
    refresh() {
      if (dialog.open && date) render();
    },
  };
}

function renderTasksView(container) {
  const { storageKey } = TASKS;
  let editingId = null;       // id edytowanego zadania
  let pendingDeleteId = null; // id zadania czekającego na potwierdzenie usunięcia
  let renderedDay = DateText.today();

  const card = el('section', 'block tasks');
  const header = el('div', 'tasks__header');
  const summary = el('p', 'tasks__summary');
  summary.setAttribute('role', 'status');
  header.append(el('h2', 'block__title', 'Lista zadań'), summary);

  // Formularz dodawania / edycji
  const form = el('form', 'tasks__form');
  form.noValidate = true;
  const formTitle = el('h3', 'alloc__group-title', 'Dodaj zadanie');
  const titleField = createFormField({
    id: 'task-title',
    label: 'Zadanie',
    input: Object.assign(el('input'), {
      type: 'text', autocomplete: 'off', maxLength: TasksCalc.TITLE_MAX_LENGTH, placeholder: 'np. Opłacić rachunek za prąd',
    }),
  });
  const deadlineField = createFormField({
    id: 'task-deadline',
    label: 'Termin',
    input: Object.assign(el('input'), { type: 'date', value: DateText.today() }),
  });
  const descriptionField = createFormField({
    id: 'task-description',
    label: 'Opis (opcjonalnie)',
    input: Object.assign(el('textarea'), { rows: 3, maxLength: TasksCalc.DESCRIPTION_MAX_LENGTH, placeholder: 'Szczegóły zadania…' }),
  });
  descriptionField.wrapper.classList.add('tasks__form-field--wide');
  descriptionField.input.parentElement.classList.add('compact-input--textarea');
  const fields = el('div', 'tasks__form-fields');
  fields.append(titleField.wrapper, deadlineField.wrapper, descriptionField.wrapper);

  const submitButton = el('button', 'button', 'Dodaj zadanie');
  submitButton.type = 'submit';
  const cancelButton = createButton('Anuluj edycję', 'button button--ghost', () => {
    exitEdit();
    render();
  });
  cancelButton.hidden = true;
  const status = el('span', 'alloc__actions-status');
  status.setAttribute('role', 'status');
  const formActions = el('div', 'sdca__form-actions');
  formActions.append(submitButton, cancelButton, status);
  form.append(formTitle, fields, formActions);

  // Listy: do zrobienia i wykonane
  const activeList = el('div', 'tasks__list');
  const doneWrap = el('details', 'tasks__done');
  const doneSummary = el('summary');
  const doneList = el('div', 'tasks__list');
  doneWrap.append(doneSummary, doneList);

  // Kalendarz – bezpośrednio pod formularzem; dane z tego samego źródła co lista (Store)
  const taskDialog = createTaskDialog();
  const dayDialog = createDayDialog({ onOpenTask: (id) => taskDialog.open(id) });
  const calendar = createTaskCalendar({
    onOpenTask: (id) => taskDialog.open(id),
    onOpenDay: (date) => dayDialog.open(date),
  });

  card.append(header, form, calendar.root, activeList, doneWrap);
  container.append(card);

  function resetForm() {
    titleField.input.value = '';
    deadlineField.input.value = DateText.today();
    descriptionField.input.value = '';
    [titleField, deadlineField, descriptionField].forEach((field) => field.showError(''));
  }

  function exitEdit() {
    editingId = null;
    formTitle.textContent = 'Dodaj zadanie';
    submitButton.textContent = 'Dodaj zadanie';
    cancelButton.hidden = true;
    resetForm();
  }

  function startEdit(task) {
    editingId = task.id;
    pendingDeleteId = null;
    titleField.input.value = task.title;
    deadlineField.input.value = TasksCalc.deadlineParts(task.deadline).date;
    descriptionField.input.value = TasksCalc.taskDescription(task);
    [titleField, deadlineField, descriptionField].forEach((field) => field.showError(''));
    formTitle.textContent = 'Edytuj zadanie';
    submitButton.textContent = 'Zapisz zmiany';
    cancelButton.hidden = false;
    status.textContent = '';
    render();
    form.scrollIntoView({ block: 'nearest' });
    titleField.input.focus();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = TasksCalc.validateTask({ title: titleField.input.value, deadline: deadlineField.input.value });
    const description = TasksCalc.normalizeDescription(descriptionField.input.value);
    const errors = result.ok ? {} : { ...result.errors };
    if (!description.ok) errors.description = description.error;
    titleField.showError(errors.title);
    deadlineField.showError(errors.deadline);
    descriptionField.showError(errors.description);
    if (!result.ok || !description.ok) {
      (errors.title ? titleField : errors.deadline ? deadlineField : descriptionField).input.focus();
      return;
    }

    const current = TasksCalc.normalizeTasks(Store.get(storageKey));
    const existing = editingId ? current.find((task) => task.id === editingId) : null;
    const task = existing
      ? { ...existing, ...result.value, description: description.value, updatedAt: new Date().toISOString() }
      : { id: createTaskId(), ...result.value, description: description.value, done: false, createdAt: new Date().toISOString() };
    // Termin z godziną: przy niezmienionej dacie zostaje oryginalny zapis (z godziną)
    if (existing && TasksCalc.deadlineParts(existing.deadline).date === result.value.deadline) task.deadline = existing.deadline;

    status.textContent = existing ? 'Zapisano zmiany.' : 'Dodano zadanie.';
    exitEdit();
    Store.set(storageKey, TasksCalc.upsertTask(current, task)); // Store odświeży listę
    titleField.input.focus();
  });

  function createTaskActions(task) {
    const box = el('div', 'sdca__actions');
    if (pendingDeleteId === task.id) {
      const keep = createButton('Nie', 'button button--small button--ghost', () => {
        pendingDeleteId = null;
        render();
      });
      box.append(
        el('span', 'sdca__confirm', 'Usunąć?'),
        createButton('Tak, usuń', 'button button--small button--danger', () => {
          pendingDeleteId = null;
          if (editingId === task.id) exitEdit();
          status.textContent = 'Usunięto zadanie.';
          Store.set(storageKey, TasksCalc.removeTask(Store.get(storageKey), task.id));
        }),
        keep
      );
      setTimeout(() => keep.focus(), 0);
    } else {
      if (!task.done) {
        box.append(createButton('Edytuj', 'button button--small button--ghost', () => startEdit(task), `Edytuj zadanie: ${task.title}`));
      }
      box.append(createButton('Usuń', 'button button--small button--ghost', () => {
        pendingDeleteId = task.id;
        render();
      }, `Usuń zadanie: ${task.title}`));
    }
    return box;
  }

  function createTaskRow(task, today) {
    const state = TasksCalc.deadlineStatus(task, today);
    const row = el('div', `task is-${state}${task.id === editingId ? ' is-editing' : ''}`);
    row.dataset.task = task.id;

    const check = el('input', 'task__check');
    check.type = 'checkbox';
    check.checked = Boolean(task.done);
    check.setAttribute('aria-label', `${task.done ? 'Oznacz jako niewykonane' : 'Oznacz jako wykonane'}: ${task.title}`);
    check.addEventListener('change', () => {
      if (editingId === task.id) exitEdit();
      status.textContent = check.checked ? 'Zadanie wykonane.' : 'Przywrócono zadanie do listy.';
      Store.set(storageKey, TasksCalc.setDone(Store.get(storageKey), task.id, check.checked, new Date().toISOString()));
    });

    const body = el('div', 'task__body');
    const meta = el('div', 'task__meta');
    const parts = TasksCalc.deadlineParts(task.deadline);
    meta.append(el('span', null, `Termin: ${DateText.format(parts.date)}${parts.time ? `, ${parts.time}` : ''}`));
    if (!task.done) {
      const label = TasksCalc.relativeLabel(task.deadline, today);
      const icon = { overdue: '⚠ ', today: '● ' }[state] || '';
      meta.append(el('span', 'task__chip', `${icon}${label}`));
    }
    body.append(el('span', 'task__title', task.title), meta);

    row.append(check, body, createTaskActions(task));
    return row;
  }

  function render() {
    const today = DateText.today();
    renderedDay = today;
    const { active, done } = TasksCalc.sortTasks(Store.get(storageKey));
    const counts = TasksCalc.summarizeTasks(Store.get(storageKey), today);
    if (editingId && !active.some((task) => task.id === editingId)) exitEdit(); // usunięte lub wykonane na innym urządzeniu

    // Podsumowanie nad listą
    if (counts.active === 0) {
      summary.textContent = counts.done ? 'Wszystkie zadania wykonane.' : 'Brak zadań.';
    } else {
      const parts = [el('span', null, `${pluralTasks(counts.active)} do zrobienia`)];
      if (counts.overdue) parts.push(' · ', el('span', 'is-overdue', `${counts.overdue} po terminie`));
      if (counts.today) parts.push(' · ', el('span', null, `${counts.today} na dziś`));
      summary.replaceChildren(...parts);
    }

    activeList.replaceChildren(...(active.length
      ? active.map((task) => createTaskRow(task, today))
      : [el('p', 'tasks__empty', counts.done ? 'Nic do zrobienia – wszystkie zadania wykonane.' : 'Brak zadań. Dodaj pierwsze zadanie powyżej.')]));

    doneWrap.hidden = done.length === 0;
    doneSummary.textContent = `Wykonane (${done.length})`;
    doneList.replaceChildren(...done.map((task) => createTaskRow(task, today)));

    calendar.render(Store.get(storageKey), today);
    taskDialog.refresh();
    dayDialog.refresh();
  }

  Store.onChange((key) => {
    if (key === storageKey) render();
  });
  // Po północy „dziś” się zmienia – odśwież po powrocie do strony i co minutę
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && DateText.today() !== renderedDay) render();
  });
  setInterval(() => {
    if (DateText.today() !== renderedDay) render();
  }, 60 * 1000);
  render();
}

/* =========================================================
   E7. STRONA GŁÓWNA: zadania na dziś + przejścia do „Wszystkie zadania” i „Portfel”
       Na liście są WYŁĄCZNIE zadania z terminem na dzisiejszą datę (lokalną) –
       filtruje TasksCalc.todayTasks, porównując same daty.
   ========================================================= */
const HomeDate = new Intl.DateTimeFormat(CONFIG.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function renderHomeView(container) {
  let renderedDay = null;

  const card = el('section', 'block home-today');
  const summary = el('p', 'tasks__summary');
  summary.setAttribute('role', 'status');
  const list = el('div', 'tasks__list');
  card.append(el('h2', 'block__title', 'Zadania na dziś'), summary, list);

  // Przejścia do istniejących widoków (adres #zadania / #portfolio)
  const links = el('nav', 'home-nav');
  links.setAttribute('aria-label', 'Przejdź do');
  [['zadania', 'Wszystkie zadania'], ['portfolio', 'Portfel'], ['budzet', 'Budżet']].forEach(([id, label]) => {
    const link = el('a', 'home-nav__link', label);
    link.href = `#${id}`;
    const arrow = el('span', null, '→');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(arrow);
    links.append(link);
  });

  container.append(card, links);

  function createTodayRow({ task, time }) {
    const row = el('div', `task home-task ${task.done ? 'is-done' : 'is-today'}`);
    const meta = el('div', 'task__meta');
    meta.append(el('span', 'task__chip', time ? `do ${time}` : 'dziś'));
    if (task.done) meta.append(el('span', null, 'wykonane'));
    const body = el('div', 'task__body');
    body.append(el('span', 'task__title', task.title), meta);
    row.append(body);
    return row;
  }

  function render() {
    const today = DateText.today(); // lokalna data użytkownika, RRRR-MM-DD
    renderedDay = today;
    const items = TasksCalc.todayTasks(Store.get(TASKS.storageKey), today);
    const open = items.filter(({ task }) => !task.done).length;

    const dateText = HomeDate.format(new Date());
    const state = items.length === 0 ? 'brak zadań na dziś'
      : open === 0 ? 'wszystkie wykonane'
        : `${pluralTasks(open)} do zrobienia`;
    summary.textContent = `${dateText.charAt(0).toUpperCase()}${dateText.slice(1)} · ${state}`;

    list.replaceChildren(...(items.length
      ? items.map(createTodayRow)
      : [el('p', 'tasks__empty', 'Brak zadań na dziś. Zadania z innymi terminami znajdziesz w „Wszystkie zadania”.')]));
  }

  Store.onChange((key) => {
    if (key === TASKS.storageKey) render();
  });
  // Po północy „dziś” się zmienia – odśwież po powrocie do strony i co minutę
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && DateText.today() !== renderedDay) render();
  });
  setInterval(() => {
    if (DateText.today() !== renderedDay) render();
  }, 60 * 1000);
  render();
}

/* =========================================================
   E8. PODZIAŁ PORTFELA: udział RSPS / SDCA w łącznej wartości (zakładki RSPS i SDCA)
       Obie zakładki zmieniają ten sam zapis (udział RSPS); SDCA = 100% − RSPS.
   ========================================================= */
function createSplitPanel({ target }) {
  const other = target === 'rsps' ? 'sdca' : 'rsps';
  const name = target.toUpperCase();
  const otherName = other.toUpperCase();
  const valueOf = (split, which) => (which === 'rsps' ? split.rspsPercent : split.sdcaPercent);

  const box = el('div', 'split');
  const field = createFormField({
    id: `split-${target}`,
    label: `Udział ${name} w łącznej wartości portfela`,
    suffix: '%',
    input: Object.assign(el('input'), { type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false }),
  });
  const note = el('span', 'split__note');
  field.wrapper.insertBefore(note, field.wrapper.lastChild); // pod polem, przed komunikatem błędu
  box.append(field.wrapper);

  function render({ force = false } = {}) {
    const split = currentSplit();
    if (force || document.activeElement !== field.input) field.input.value = Percent.format(valueOf(split, target));
    note.textContent = `${otherName}: ${Percent.format(valueOf(split, other))}% · razem 100%. Wartość ${name} liczy się automatycznie.`;
  }

  field.input.addEventListener('input', () => {
    const result = RspsCalc.parsePercent(field.input.value);
    if (!result.ok || result.value === null) {
      field.showError(result.ok ? 'Wpisz procent od 0 do 100.' : result.error);
      return;
    }
    field.showError('');
    const rspsPercent = target === 'rsps' ? result.value : RspsCalc.complementPercent(result.value);
    if (Store.get(PORTFOLIO_SPLIT.storageKey) !== rspsPercent) Store.set(PORTFOLIO_SPLIT.storageKey, rspsPercent);
    render();
  });
  field.input.addEventListener('blur', () => {
    field.showError('');
    render({ force: true }); // po wyjściu z pola – zapisana wartość, ładnie sformatowana
  });
  Store.onChange((key) => {
    if (key === PORTFOLIO_SPLIT.storageKey) render();
  });
  render({ force: true });
  return box;
}

/** Typy dodatkowych paneli, których można użyć w BLOCKS (pole "sections"). */
const SECTION_RENDERERS = {
  split: createSplitPanel,
  live: createLivePanel,
  allocation: createAllocationPanel,
  sdcaAllocations: createSdcaPanel,
  performance: createPerformancePanel,
};

/* =========================================================
   E9. BUDŻET (zakładka „Budżet”): dochody, wydatki, oszczędności, rozliczenia cykliczne
       Tylko wyświetlanie – obliczenia są w pliku budget-calc.js.
       Zapis jak reszta danych (przeglądarka + chmura), klucze w BUDGET.
   ========================================================= */
const BUDGET = {
  incomesKey: 'budget:incomes',
  expensesKey: 'budget:expenses', // zwykłe (jednorazowe) wydatki
  savingsKey: 'budget:savings',
  recurringKey: 'budget:recurring',
  goalKey: 'budget:savingsGoal', // miesięczny cel oszczędności – wspólny dla wszystkich miesięcy
  currency: 'zł',
};

function createBudgetId() {
  return `b_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function pluralPayments(count) {
  return count === 1 ? '1 płatność' : `${count} płatności`;
}

/** Pole kwoty w złotych (tekst + klawiatura liczbowa, przecinek lub kropka). */
function createBudgetAmountField(id, label = 'Kwota') {
  return createFormField({
    id,
    label,
    suffix: BUDGET.currency,
    input: Object.assign(el('input'), {
      type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, placeholder: 'np. 1500,00',
    }),
  });
}

/** Kwota z pola: { amount, error } – błąd formatu (litery, minus) pochodzi z Money.parse. */
function readBudgetAmount(field) {
  const parsed = Money.parse(field.input.value);
  return parsed.ok ? { amount: parsed.value, error: null } : { amount: null, error: parsed.error };
}

/** Akcje wiersza: Edytuj / Usuń z potwierdzeniem (jak w liście zadań i alokacjach). */
function createBudgetActions({ isPending, onEdit, onAskDelete, onCancelDelete, onDelete, label }) {
  const box = el('div', 'sdca__actions');
  if (isPending) {
    const keep = createButton('Nie', 'button button--small button--ghost', onCancelDelete);
    box.append(
      el('span', 'sdca__confirm', 'Usunąć?'),
      createButton('Tak, usuń', 'button button--small button--danger', onDelete),
      keep
    );
    setTimeout(() => keep.focus(), 0);
  } else {
    box.append(
      createButton('Edytuj', 'button button--small button--ghost', onEdit, `Edytuj: ${label}`),
      createButton('Usuń', 'button button--small button--ghost', onAskDelete, `Usuń: ${label}`)
    );
  }
  return box;
}

function renderBudgetView(container) {
  const { currency } = BUDGET;
  const monthOf = (isoDate) => ({ year: Number(isoDate.slice(0, 4)), month: Number(isoDate.slice(5, 7)) - 1 });
  let view = monthOf(DateText.today()); // oglądany miesiąc (bez zapisu – po otwarciu zawsze bieżący)

  const monthName = ({ year, month }) => capitalize(MonthTitle.format(new Date(Date.UTC(year, month, 1))));
  const sameMonth = (a, b) => a.year === b.year && a.month === b.month;
  /** Domyślna data nowego wpisu: dziś w bieżącym miesiącu, inaczej 1. dzień oglądanego miesiąca. */
  const defaultDate = () => (sameMonth(view, monthOf(DateText.today()))
    ? DateText.today()
    : `${view.year}-${String(view.month + 1).padStart(2, '0')}-01`);
  const goalValue = () => {
    const value = Store.get(BUDGET.goalKey);
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  };

  const card = el('section', 'block budget');

  // Nagłówek z wyborem miesiąca
  const header = el('div', 'budget__header');
  const titleBox = el('div', 'tasks__header');
  const summaryLine = el('p', 'tasks__summary');
  summaryLine.setAttribute('role', 'status');
  titleBox.append(el('h2', 'block__title', 'Budżet'), summaryLine);
  const monthLabel = el('span', 'cal__month');
  monthLabel.setAttribute('aria-live', 'polite');
  const nav = el('div', 'cal__nav');
  nav.append(
    createButton('‹', 'button button--small button--ghost', () => go(-1), 'Poprzedni miesiąc'),
    monthLabel,
    createButton('›', 'button button--small button--ghost', () => go(1), 'Następny miesiąc'),
    createButton('Dziś', 'button button--small button--ghost', () => setView(monthOf(DateText.today())))
  );
  header.append(titleBox, nav);

  // Podsumowanie miesiąca
  const stats = el('div', 'sdca__stats');
  stats.setAttribute('aria-live', 'polite');
  const incomeStat = createStat('Dochody');
  const expenseStat = createStat('Wydatki');
  const savedStat = createStat('Zaoszczędzone');
  const recurringStat = createStat('Rozliczenia cykliczne');
  const leftStat = createStat('Zostaje');
  stats.append(incomeStat.root, expenseStat.root, savedStat.root, recurringStat.root, leftStat.root);

  // Miesięczny cel oszczędności z paskiem postępu
  const goalBox = el('div', 'budget__goal');
  const goalField = createBudgetAmountField('budget-goal', 'Miesięczny cel oszczędności');
  goalField.input.placeholder = 'np. 1000';
  const progress = el('div', 'budget__progress');
  const goalBar = el('div', 'budget__bar');
  goalBar.setAttribute('role', 'progressbar');
  goalBar.setAttribute('aria-label', 'Postęp celu oszczędności');
  goalBar.setAttribute('aria-valuemin', '0');
  goalBar.setAttribute('aria-valuemax', '100');
  const goalFill = el('div', 'budget__bar-fill');
  goalBar.append(goalFill);
  const goalNote = el('p', 'budget__goal-note');
  progress.append(goalBar, goalNote);
  goalBox.append(goalField.wrapper, progress);

  goalField.input.addEventListener('input', () => {
    const parsed = Money.parse(goalField.input.value);
    if (!parsed.ok) return goalField.showError(parsed.error);
    if (parsed.value === 0) return goalField.showError('Cel musi być większy od zera.');
    const value = parsed.value === null ? null : Math.round(parsed.value * 100) / 100;
    if (Store.get(BUDGET.goalKey) !== value) Store.set(BUDGET.goalKey, value);
  });
  goalField.input.addEventListener('focus', () => {
    if (goalField.input.getAttribute('aria-invalid') !== 'true') goalField.input.value = Money.toEditable(goalValue());
  });
  goalField.input.addEventListener('blur', () => {
    goalField.showError('');
    goalField.input.value = Money.format(goalValue()); // po wyjściu z pola – zapisana wartość
  });

  /* ---------- Sekcja wpisów: dochody, wydatki albo oszczędności ---------- */
  function createEntrySection({ key, id, title, addLabel, textName, textLabel, placeholder, noun, addedText, emptyText }) {
    let editingId = null;
    let pendingDeleteId = null;

    const section = el('section', 'budget__section');
    section.setAttribute('aria-label', title);
    const head = el('div', 'budget__section-head');
    const total = el('span', 'budget__section-total');
    head.append(el('h3', 'alloc__group-title', title), total);

    const form = el('form', 'tasks__form budget__form');
    form.noValidate = true;
    const formTitle = el('h4', 'budget__form-title', addLabel);
    const amountField = createBudgetAmountField(`${id}-amount`);
    const textField = createFormField({
      id: `${id}-text`,
      label: textName,
      input: Object.assign(el('input'), {
        type: 'text', autocomplete: 'off', maxLength: BudgetCalc.TEXT_MAX_LENGTH, placeholder,
      }),
    });
    const dateField = createFormField({
      id: `${id}-date`,
      label: 'Data',
      input: Object.assign(el('input'), { type: 'date', value: defaultDate() }),
    });
    const fields = el('div', 'budget__form-fields');
    fields.append(amountField.wrapper, textField.wrapper, dateField.wrapper);

    const submitButton = el('button', 'button', addLabel);
    submitButton.type = 'submit';
    const cancelButton = createButton('Anuluj edycję', 'button button--ghost', () => {
      exitEdit();
      render();
    });
    cancelButton.hidden = true;
    const status = el('span', 'alloc__actions-status');
    status.setAttribute('role', 'status');
    const formActions = el('div', 'sdca__form-actions');
    formActions.append(submitButton, cancelButton, status);
    form.append(formTitle, fields, formActions);

    const list = el('div', 'budget__list');
    section.append(head, form, list);

    const allFields = [amountField, textField, dateField];

    function resetForm() {
      amountField.input.value = '';
      textField.input.value = '';
      dateField.input.value = defaultDate();
      allFields.forEach((field) => field.showError(''));
    }

    function exitEdit() {
      editingId = null;
      formTitle.textContent = addLabel;
      submitButton.textContent = addLabel;
      cancelButton.hidden = true;
      resetForm();
    }

    function startEdit(entry) {
      editingId = entry.id;
      pendingDeleteId = null;
      amountField.input.value = Money.toEditable(entry.amount);
      textField.input.value = entry.description;
      dateField.input.value = entry.date;
      allFields.forEach((field) => field.showError(''));
      formTitle.textContent = `Edytuj ${noun}`;
      submitButton.textContent = 'Zapisz zmiany';
      cancelButton.hidden = false;
      status.textContent = '';
      render();
      form.scrollIntoView({ block: 'nearest' });
      amountField.input.focus();
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const { amount, error } = readBudgetAmount(amountField);
      const result = BudgetCalc.validateEntry(
        { amount, description: textField.input.value, date: dateField.input.value }, textLabel);
      const errors = result.ok ? {} : { ...result.errors };
      if (error) errors.amount = error;
      amountField.showError(errors.amount);
      textField.showError(errors.description);
      dateField.showError(errors.date);
      if (Object.keys(errors).length) {
        (errors.amount ? amountField : errors.description ? textField : dateField).input.focus();
        return;
      }

      const current = BudgetCalc.normalizeEntries(Store.get(key));
      const existing = editingId ? current.find((entry) => entry.id === editingId) : null;
      const now = new Date().toISOString();
      const entry = existing
        ? { ...existing, ...result.value, updatedAt: now }
        : { id: createBudgetId(), ...result.value, createdAt: now };

      // Wpis z innego miesiąca – pokaż ten miesiąc, żeby wpis był widoczny
      const target = monthOf(entry.date);
      const moved = !sameMonth(target, view);
      if (moved) view = target;
      exitEdit();
      status.textContent = `${existing ? 'Zapisano zmiany.' : addedText}${moved ? ` Pokazuję: ${monthName(view)}.` : ''}`;
      Store.set(key, BudgetCalc.upsertById(current, entry)); // Store odświeży cały widok
      amountField.input.focus();
    });

    function createRow(entry) {
      const row = el('div', `budget__row${entry.id === editingId ? ' is-editing' : ''}`);
      row.dataset.entry = entry.id;
      const body = el('div', 'task__body');
      const meta = el('div', 'task__meta');
      meta.append(el('span', null, DateText.format(entry.date)));
      body.append(el('span', 'task__title', entry.description), meta);
      const label = `${entry.description}, ${formatAmount(entry.amount, currency)}`;
      row.append(body, el('span', 'budget__amount', formatAmount(entry.amount, currency)), createBudgetActions({
        label,
        isPending: pendingDeleteId === entry.id,
        onEdit: () => startEdit(entry),
        onAskDelete: () => {
          pendingDeleteId = entry.id;
          render();
        },
        onCancelDelete: () => {
          pendingDeleteId = null;
          render();
        },
        onDelete: () => {
          pendingDeleteId = null;
          if (editingId === entry.id) exitEdit();
          status.textContent = 'Usunięto.';
          Store.set(key, BudgetCalc.removeById(Store.get(key), entry.id));
        },
      }));
      return row;
    }

    function render() {
      const all = Store.get(key);
      if (editingId && !BudgetCalc.normalizeEntries(all).some((entry) => entry.id === editingId)) exitEdit(); // usunięty na innym urządzeniu
      const items = BudgetCalc.entriesInMonth(all, view.year, view.month);
      total.textContent = formatAmount(BudgetCalc.sumAmounts(items), currency);
      list.replaceChildren(...(items.length
        ? items.map(createRow)
        : [el('p', 'tasks__empty', `${emptyText} (${monthName(view)}).`)]));
    }

    /** Po zmianie miesiąca: nowy wpis domyślnie w oglądanym miesiącu. */
    function onMonthChange() {
      status.textContent = '';
      if (!editingId) dateField.input.value = defaultDate();
    }

    return { root: section, render, onMonthChange };
  }

  /* ---------- Sekcja rozliczeń cyklicznych ---------- */
  function createRecurringSection() {
    const key = BUDGET.recurringKey;
    const addLabel = 'Dodaj rozliczenie';
    let editingId = null;
    let pendingDeleteId = null;

    const section = el('section', 'budget__section');
    section.setAttribute('aria-label', 'Rozliczenia cykliczne');
    const head = el('div', 'budget__section-head');
    const total = el('span', 'budget__section-total');
    head.append(el('h3', 'alloc__group-title', 'Rozliczenia cykliczne'), total);
    const hint = el('p', 'budget__hint',
      'Subskrypcje, czynsz, raty. Płatności liczą się w każdym miesiącu według częstotliwości – od daty następnej płatności (może być w przeszłości).');

    const form = el('form', 'tasks__form budget__form');
    form.noValidate = true;
    const formTitle = el('h4', 'budget__form-title', addLabel);
    const nameField = createFormField({
      id: 'budget-recurring-name',
      label: 'Nazwa',
      input: Object.assign(el('input'), {
        type: 'text', autocomplete: 'off', maxLength: BudgetCalc.TEXT_MAX_LENGTH, placeholder: 'np. Czynsz, Netflix, rata za auto',
      }),
    });
    const amountField = createBudgetAmountField('budget-recurring-amount');
    const frequencySelect = el('select');
    Object.entries(BudgetCalc.FREQUENCIES).forEach(([value, { label }]) => {
      const option = el('option', null, label);
      option.value = value;
      frequencySelect.append(option);
    });
    const frequencyField = createFormField({ id: 'budget-recurring-frequency', label: 'Częstotliwość', input: frequencySelect });
    frequencySelect.addEventListener('change', () => frequencyField.showError(''));
    const dateField = createFormField({
      id: 'budget-recurring-date',
      label: 'Data następnej płatności',
      input: Object.assign(el('input'), { type: 'date' }),
    });
    const fields = el('div', 'budget__form-fields budget__form-fields--recurring');
    fields.append(nameField.wrapper, amountField.wrapper, frequencyField.wrapper, dateField.wrapper);

    const submitButton = el('button', 'button', addLabel);
    submitButton.type = 'submit';
    const cancelButton = createButton('Anuluj edycję', 'button button--ghost', () => {
      exitEdit();
      render();
    });
    cancelButton.hidden = true;
    const status = el('span', 'alloc__actions-status');
    status.setAttribute('role', 'status');
    const formActions = el('div', 'sdca__form-actions');
    formActions.append(submitButton, cancelButton, status);
    form.append(formTitle, fields, formActions);

    const list = el('div', 'budget__list');
    section.append(head, hint, form, list);

    const allFields = [nameField, amountField, frequencyField, dateField];

    function resetForm() {
      nameField.input.value = '';
      amountField.input.value = '';
      frequencySelect.value = 'monthly';
      dateField.input.value = DateText.today();
      allFields.forEach((field) => field.showError(''));
    }

    function exitEdit() {
      editingId = null;
      formTitle.textContent = addLabel;
      submitButton.textContent = addLabel;
      cancelButton.hidden = true;
      resetForm();
    }

    function startEdit(item) {
      editingId = item.id;
      pendingDeleteId = null;
      nameField.input.value = item.name;
      amountField.input.value = Money.toEditable(item.amount);
      frequencySelect.value = item.frequency;
      dateField.input.value = item.nextDate;
      allFields.forEach((field) => field.showError(''));
      formTitle.textContent = 'Edytuj rozliczenie';
      submitButton.textContent = 'Zapisz zmiany';
      cancelButton.hidden = false;
      status.textContent = '';
      render();
      form.scrollIntoView({ block: 'nearest' });
      nameField.input.focus();
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const { amount, error } = readBudgetAmount(amountField);
      const result = BudgetCalc.validateRecurring({
        name: nameField.input.value, amount, frequency: frequencySelect.value, nextDate: dateField.input.value,
      });
      const errors = result.ok ? {} : { ...result.errors };
      if (error) errors.amount = error;
      nameField.showError(errors.name);
      amountField.showError(errors.amount);
      frequencyField.showError(errors.frequency);
      dateField.showError(errors.nextDate);
      if (Object.keys(errors).length) {
        const first = errors.name ? nameField : errors.amount ? amountField : errors.frequency ? frequencyField : dateField;
        first.input.focus();
        return;
      }

      const current = BudgetCalc.normalizeRecurring(Store.get(key));
      const existing = editingId ? current.find((item) => item.id === editingId) : null;
      const now = new Date().toISOString();
      const { nextDate } = result.value;
      const item = existing
        ? {
          ...existing,
          ...result.value,
          // przesunięcie następnej płatności (np. po opłaceniu) nie kasuje płatności z wcześniejszych miesięcy
          firstDate: [existing.firstDate || existing.nextDate, nextDate].filter(BudgetCalc.isValidDate).sort()[0],
          updatedAt: now,
        }
        : { id: createBudgetId(), ...result.value, firstDate: nextDate, createdAt: now };

      status.textContent = existing ? 'Zapisano zmiany.' : 'Dodano rozliczenie.';
      exitEdit();
      Store.set(key, BudgetCalc.upsertById(current, item)); // Store odświeży cały widok
      nameField.input.focus();
    });

    function createRow(item, today) {
      const dates = BudgetCalc.recurringOccurrences(item, view.year, view.month);
      const next = BudgetCalc.nextOccurrence(item, today);
      const row = el('div', `budget__row${item.id === editingId ? ' is-editing' : ''}${dates.length ? '' : ' is-inactive'}`);
      row.dataset.recurring = item.id;
      const body = el('div', 'task__body');
      const meta = el('div', 'task__meta');
      meta.append(el('span', 'task__chip', BudgetCalc.FREQUENCIES[item.frequency].label));
      if (next) meta.append(el('span', null, `następna: ${DateText.format(next)}`));
      meta.append(el('span', null, dates.length
        ? `${monthName(view)}: ${dates.map((date) => date.slice(8, 10) + '.' + date.slice(5, 7)).join(', ')}${dates.length > 1 ? ` (${dates.length} × ${formatAmount(item.amount, currency)})` : ''}`
        : `${monthName(view)}: brak płatności`));
      body.append(el('span', 'task__title', item.name), meta);
      row.append(body, el('span', 'budget__amount', formatAmount(item.amount, currency)), createBudgetActions({
        label: `${item.name}, ${formatAmount(item.amount, currency)}`,
        isPending: pendingDeleteId === item.id,
        onEdit: () => startEdit(item),
        onAskDelete: () => {
          pendingDeleteId = item.id;
          render();
        },
        onCancelDelete: () => {
          pendingDeleteId = null;
          render();
        },
        onDelete: () => {
          pendingDeleteId = null;
          if (editingId === item.id) exitEdit();
          status.textContent = 'Usunięto rozliczenie.';
          Store.set(key, BudgetCalc.removeById(Store.get(key), item.id));
        },
      }));
      return row;
    }

    function render(summary) {
      const today = DateText.today();
      const items = BudgetCalc.normalizeRecurring(Store.get(key));
      if (editingId && !items.some((item) => item.id === editingId)) exitEdit(); // usunięte na innym urządzeniu
      total.textContent = formatAmount(summary ? summary.recurring : 0, currency);
      const sorted = items.slice().sort((a, b) => String(BudgetCalc.nextOccurrence(a, today)).localeCompare(String(BudgetCalc.nextOccurrence(b, today)))
        || a.name.localeCompare(b.name, CONFIG.locale));
      list.replaceChildren(...(sorted.length
        ? sorted.map((item) => createRow(item, today))
        : [el('p', 'tasks__empty', 'Brak rozliczeń cyklicznych. Dodaj subskrypcję, czynsz albo ratę powyżej.')]));
    }

    resetForm();
    return { root: section, render, onMonthChange: () => { status.textContent = ''; } };
  }

  const incomes = createEntrySection({
    key: BUDGET.incomesKey,
    id: 'budget-income',
    title: 'Dochody',
    addLabel: 'Dodaj dochód',
    textName: 'Źródło / opis',
    textLabel: 'źródło lub opis',
    placeholder: 'np. Wypłata, premia, zwrot podatku',
    noun: 'dochód',
    addedText: 'Dodano dochód.',
    emptyText: 'Brak dochodów w tym miesiącu',
  });
  const expenses = createEntrySection({
    key: BUDGET.expensesKey,
    id: 'budget-expense',
    title: 'Wydatki',
    addLabel: 'Dodaj wydatek',
    textName: 'Na co / opis',
    textLabel: 'na co lub opis',
    placeholder: 'np. Zakupy spożywcze, paliwo, prezent',
    noun: 'wydatek',
    addedText: 'Dodano wydatek.',
    emptyText: 'Brak wydatków w tym miesiącu',
  });
  const savings = createEntrySection({
    key: BUDGET.savingsKey,
    id: 'budget-saving',
    title: 'Oszczędności',
    addLabel: 'Dodaj oszczędność',
    textName: 'Opis',
    textLabel: 'opis',
    placeholder: 'np. Konto oszczędnościowe, poduszka finansowa',
    noun: 'oszczędność',
    addedText: 'Dodano oszczędność.',
    emptyText: 'Brak oszczędności w tym miesiącu',
  });
  const recurring = createRecurringSection();

  card.append(header, stats, goalBox, incomes.root, expenses.root, savings.root, recurring.root);
  container.append(card);

  function renderSummary(s) {
    incomeStat.set(formatAmount(s.income, currency), s.income > 0 ? '' : 'Brak dochodów w tym miesiącu');
    expenseStat.set(formatAmount(s.expenses, currency), s.expenses > 0 ? '' : 'Brak wydatków w tym miesiącu');
    let savedNote = '';
    if (s.savingsRate !== null) savedNote = `${Percent.format(s.savingsRate)}% dochodów (stopa oszczędności)`;
    else if (s.saved > 0) savedNote = 'Brak dochodów – stopy oszczędności nie da się policzyć';
    savedStat.set(formatAmount(s.saved, currency), savedNote);
    recurringStat.set(formatAmount(s.recurring, currency), s.recurringCount ? pluralPayments(s.recurringCount) : 'Brak płatności w tym miesiącu');
    leftStat.set(formatAmount(s.left, currency),
      s.left < 0 ? `Brakuje ${formatAmount(-s.left, currency)} – wydatki i oszczędności przewyższają dochody` : 'Dochody − wydatki − oszczędności − rozliczenia',
      s.left < 0 ? 'over' : '');

    const empty = s.income === 0 && s.expenses === 0 && s.saved === 0 && s.recurringCount === 0;
    summaryLine.textContent = empty
      ? `${monthName(view)}: brak wpisów. Dodaj dochody, wydatki, oszczędności lub rozliczenia cykliczne poniżej.`
      : `${monthName(view)}: dochody − wydatki − oszczędności − rozliczenia cykliczne = zostaje ${formatAmount(s.left, currency)}.`;
  }

  function renderGoal(s) {
    if (document.activeElement !== goalField.input) goalField.input.value = Money.format(goalValue());
    if (s.goal === null) {
      goalBar.hidden = true;
      goalNote.className = 'budget__goal-note';
      goalNote.textContent = 'Ustaw cel, aby co miesiąc widzieć postęp oszczędzania.';
      return;
    }
    const done = s.goalProgress >= 100;
    goalBar.hidden = false;
    goalBar.classList.toggle('is-complete', done);
    goalBar.setAttribute('aria-valuenow', String(Math.min(s.goalProgress, 100)));
    goalFill.style.width = `${Math.min(s.goalProgress, 100)}%`;
    goalNote.className = `budget__goal-note${done ? ' is-complete' : ''}`;
    const missing = (Math.round(s.goal * 100) - Math.round(s.saved * 100)) / 100;
    goalNote.textContent = done
      ? `Cel osiągnięty: ${formatAmount(s.saved, currency)} z ${formatAmount(s.goal, currency)} (${Percent.format(s.goalProgress)}%).`
      : `${formatAmount(s.saved, currency)} z ${formatAmount(s.goal, currency)} (${Percent.format(s.goalProgress)}%) · brakuje ${formatAmount(missing, currency)}`;
  }

  function render() {
    monthLabel.textContent = monthName(view);
    const summary = BudgetCalc.monthlySummary({
      incomes: Store.get(BUDGET.incomesKey),
      expenses: Store.get(BUDGET.expensesKey),
      savings: Store.get(BUDGET.savingsKey),
      recurring: Store.get(BUDGET.recurringKey),
      goal: goalValue(),
    }, view.year, view.month);
    renderSummary(summary);
    renderGoal(summary);
    incomes.render();
    expenses.render();
    savings.render();
    recurring.render(summary);
  }

  function setView(next) {
    if (sameMonth(next, view)) return;
    view = next;
    [incomes, expenses, savings, recurring].forEach((section) => section.onMonthChange());
    render();
  }

  function go(delta) {
    const index = view.year * 12 + view.month + delta;
    setView({ year: Math.floor(index / 12), month: index % 12 });
  }

  Store.onChange((key) => {
    if (key.startsWith('budget:')) render();
  });
  // „Następna płatność” zależy od dzisiejszej daty – odśwież po powrocie do strony
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) render();
  });
  render();
}

/* =========================================================
   F. START APLIKACJI
   ========================================================= */
/* =========================================================
   F0. ZAKŁADKI CENTRUM ZARZĄDZANIA
       Aby dodać zakładkę: dopisz obiekt do APP_VIEWS
         id     – nazwa w adresie (#id): małe litery, cyfry, myślniki
         title  – napis na zakładce
         render – funkcja, która rysuje zawartość w podanym kontenerze
         nav    – false: bez przycisku „Wróć na stronę główną” (tylko strona główna)
       Pierwsza pozycja to strona startowa – otwiera się, gdy w adresie nie ma innej (#zadania, #portfolio).
   ========================================================= */
const APP_VIEWS = [
  { id: 'start', title: 'Strona główna', render: renderHomeView, nav: false },
  { id: 'zadania', title: 'Lista zadań', render: renderTasksView },
  { id: 'portfolio', title: 'Portfolio inwestycyjne', render: renderPortfolioView },
  { id: 'budzet', title: 'Budżet', render: renderBudgetView },
];

/** Zakładka „Portfolio inwestycyjne” – cała dotychczasowa aplikacja portfela, bez zmian. */
function renderPortfolioView(container) {
  const blocks = el('div', 'blocks');
  blocks.append(...BLOCKS.map((block) => createBlock(block)));
  container.append(blocks);
}

function renderApp() {
  const app = document.getElementById('app');
  const nav = document.getElementById('app-nav');
  const isView = (id) => APP_VIEWS.some((view) => view.id === id);
  const fromHash = () => decodeURIComponent(location.hash.slice(1));
  const homeId = APP_VIEWS[0].id;
  const initialId = isView(fromHash()) ? fromHash() : homeId; // bez widoku w adresie: strona główna

  // Na każdym ekranie poza stroną główną: przycisk powrotu (zamiast paska zakładek)
  const back = el('a', 'button button--ghost back-link', '← Wróć na stronę główną');
  back.href = `#${homeId}`;
  nav.replaceChildren(back);

  const panels = APP_VIEWS.map((view) => {
    const panel = el('section', 'app-view');
    panel.id = `view-${view.id}`;
    panel.dataset.view = view.id;
    panel.setAttribute('aria-label', view.title);
    view.render(panel);
    return panel;
  });

  function select(id, { save = true } = {}) {
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.view !== id;
    });
    nav.hidden = APP_VIEWS.find((view) => view.id === id).nav === false;
    document.getElementById('open-new-tab').href = `${CONFIG.appUrl}#${id}`;
    if (save && fromHash() !== id) location.hash = id; // widok w adresie – można go zapisać w zakładkach przeglądarki
    window.scrollTo(0, 0);
  }

  app.replaceChildren(...panels);
  select(initialId, { save: false });

  // Przejścia przez adres (#start, #zadania, #portfolio) – z linków na stronie głównej, przycisku powrotu i „Wstecz”
  window.addEventListener('hashchange', () => {
    const id = fromHash();
    if (isView(id)) select(id);
  });
}

/**
 * Przelicza RSPS i SDCA z łącznej wartości portfela (proporcje: PORTFOLIO_SPLIT).
 * Zapisuje tylko wtedy, gdy wynik różni się od obecnych wartości.
 * Niepoprawna kwota nigdy tu nie trafia (pole jej nie zapisuje), a gdyby trafiła,
 * splitPortfolio zwróci null i nic się nie zmieni.
 */
function applyPortfolioSplit() {
  const { totalKey, rspsKey, sdcaKey } = PORTFOLIO_SPLIT;
  const { rspsPercent, sdcaPercent } = currentSplit();
  const split = RspsCalc.splitPortfolio(Store.get(totalKey), rspsPercent, sdcaPercent);
  if (!split) return;
  if (Store.get(rspsKey) !== split.rsps) Store.set(rspsKey, split.rsps);
  if (Store.get(sdcaKey) !== split.sdca) Store.set(sdcaKey, split.sdca);
}

/**
 * Zapisuje dzisiejszy punkt historii, jeśli coś się zmieniło.
 * Gdy są ceny live – wartości live (RSPS, SDCA, razem); inaczej wpisane wartości.
 */
function recordPerformance() {
  const { storageKey, sources } = PERFORMANCE;
  const live = computeLiveTotals();
  const point = live.hasLive && LivePrices.usable()
    ? { total: live.total, rsps: live.rsps.total, sdca: live.sdca.total }
    : { total: Store.get(sources.total), rsps: Store.get(sources.rsps), sdca: Store.get(sources.sdca) };
  const { history, changed } = PerformanceCalc.recordSnapshot(Store.get(storageKey), { date: DateText.today(), ...point });
  if (changed) Store.set(storageKey, history);
}

let recordQueued = false;
function scheduleRecordPerformance() {
  if (recordQueued) return;
  recordQueued = true;
  setTimeout(() => {
    recordQueued = false;
    recordPerformance();
  }, 0);
}

/** RSPS: zapamiętuje ilość coina, gdy zmieniła się wpisana obecna wartość (wartość / aktualna cena). */
function reconcileHoldings() {
  if (!LivePrices.fresh()) return;
  RSPS_ALLOCATION.groups.flatMap((group) => group.items).forEach((name) => {
    const id = LiveCalc.idFor(name);
    if (!id) return;
    const keys = allocationKeys(RSPS_ALLOCATION.storagePrefix, name);
    const current = Store.get(keys.current);
    const holding = Store.get(keys.holding);
    if (LiveCalc.needsQuantity(current, holding)) {
      const price = LivePrices.price(id);
      const qty = LiveCalc.quantityFromValue(current, price);
      if (qty !== null) Store.set(keys.holding, { qty, basis: current, price, at: new Date().toISOString() });
    } else if (!(current > 0) && holding) {
      Store.set(keys.holding, null); // pozycja wyzerowana – nie ma czego wyceniać
    }
  });
}

/** SDCA: dla alokacji bez ceny zakupu pobiera cenę BTC z dnia alokacji i zapisuje kupione BTC. */
let sdcaPricing = false;
async function reconcileSdcaPurchases() {
  if (sdcaPricing || !LivePrices.fresh()) return;
  const { storageKey } = SDCA_ALLOCATIONS;
  const missing = SdcaCalc.normalizeAllocations(Store.get(storageKey)).filter((entry) => !(entry.btc > 0));
  if (!missing.length) return;
  sdcaPricing = true;
  try {
    const priceByDate = {};
    for (const date of [...new Set(missing.map((entry) => entry.date))]) {
      priceByDate[date] = await LivePrices.btcPriceOn(date); // po kolei – oszczędnie dla CoinGecko
    }
    let changed = false;
    const next = SdcaCalc.normalizeAllocations(Store.get(storageKey)).map((entry) => {
      if (entry.btc > 0) return entry;
      const price = priceByDate[entry.date];
      const btc = LiveCalc.quantityFromValue(entry.amount, price);
      if (btc === null) return entry;
      changed = true;
      return { ...entry, btc, btcPrice: price };
    });
    if (changed) Store.set(storageKey, next);
  } finally {
    sdcaPricing = false;
  }
}

/**
 * „Otwórz w nowej karcie” (strona w Claude na całej karcie – zapis w chmurze działa)
 * i „Pełny ekran” (ta sama strona rozciągnięta na cały ekran).
 */
function setupViewControls() {
  const openLink = document.getElementById('open-new-tab');
  if (!openLink.getAttribute('href')) openLink.href = CONFIG.appUrl; // renderApp ustawia adres z otwartą zakładką

  const button = document.getElementById('toggle-fullscreen');
  const root = document.documentElement;
  if (!document.fullscreenEnabled || typeof root.requestFullscreen !== 'function') return; // przeglądarka nie pozwala
  button.hidden = false;

  const update = () => {
    button.textContent = document.fullscreenElement ? 'Zamknij pełny ekran' : 'Pełny ekran';
  };
  button.addEventListener('click', () => {
    const action = document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen();
    Promise.resolve(action).catch(() => {
      button.hidden = true; // ten widok nie pozwala na pełny ekran – zostaje „Otwórz w nowej karcie”
    });
  });
  document.addEventListener('fullscreenchange', update);
  update();
}

function renderSyncStatus(state) {
  const message = CLOUD_MESSAGES[state] || CLOUD_MESSAGES.local;
  const badge = document.getElementById('sync-status');
  badge.className = `sync-status is-${state}`;
  badge.textContent = message.badge;
  document.getElementById('storage-info').textContent = message.footer;
}

function showStorageWarning() {
  const notice = document.getElementById('notice');
  if (Storage.available || Cloud.isActive()) {
    notice.replaceChildren();
    return;
  }
  notice.replaceChildren(
    el('div', 'notice',
      'Ta przeglądarka blokuje zapisywanie danych dla tej strony – wpisane wartości znikną po odświeżeniu. ' +
      'Spróbuj otworzyć plik w Chrome, Edge lub Firefox (poza trybem prywatnym).')
  );
}

Store.init();
applyPortfolioSplit(); // dopasuj zapisane wcześniej wartości do podziału
Store.onChange((key) => {
  const { totalKey, rspsKey, sdcaKey, storageKey } = PORTFOLIO_SPLIT;
  if (key === totalKey || key === rspsKey || key === sdcaKey || key === storageKey) applyPortfolioSplit();
});
recordPerformance(); // dzisiejszy punkt wykresu „Wyniki portfela”
Store.onChange((key) => {
  if (key === PERFORMANCE.storageKey) return;
  scheduleRecordPerformance(); // wpisane wartości, ilości, alokacje i ceny wpływają na punkt
  if (key.startsWith(`${RSPS_ALLOCATION.storagePrefix}:`) && key.endsWith(':current')) reconcileHoldings();
  if (key === SDCA_ALLOCATIONS.storageKey) reconcileSdcaPurchases();
});
LivePrices.onChange(() => {
  reconcileHoldings();
  reconcileSdcaPurchases();
  scheduleRecordPerformance();
});
renderApp();
Store.onChange(showStorageWarning);
showStorageWarning();

Cloud.onStateChange((state) => {
  renderSyncStatus(state);
  showStorageWarning();
  if (state === 'synced') recordPerformance(); // dane z chmury mogą nie mieć jeszcze dzisiejszego punktu
});
Cloud.init();
LivePrices.init(); // ceny live z konektora CoinGecko (tylko na stronie w Claude)
setupViewControls();
