# Centrum zarządzania

Prosta strona do zarządzania zadaniami, portfelem inwestycyjnym (RSPS / SDCA) i budżetem miesięcznym.
Czysty HTML, CSS i JavaScript – bez bibliotek i bez instalacji.

## Uruchomienie

Otwórz `index.html` w przeglądarce albo włącz **GitHub Pages** (Settings → Pages → Branch: `main`, folder `/ (root)`).

## Pliki

| Plik | Zawartość |
|---|---|
| `index.html` | Wygląd strony: struktura HTML i style CSS |
| `app.js` | Logika strony: widoki, formularze, zapis danych, synchronizacja z chmurą Claude |
| `rsps-calc.js` | Obliczenia rozdysponowania RSPS i sygnałów |
| `sdca-calc.js` | Obliczenia alokacji SDCA |
| `performance-calc.js` | Historia i wykres wyników portfela |
| `live-calc.js` | Wartość live z cen CoinGecko |
| `tasks-calc.js` | Lista zadań i kalendarz |
| `budget-calc.js` | Budżet: dochody, wydatki, oszczędności, rozliczenia cykliczne |
| `testy.html` | Testy obliczeń – otwórz w przeglądarce |

## Zapis danych

Poza Claude dane zapisują się w pamięci przeglądarki (localStorage) – osobno na każdym urządzeniu.
Synchronizacja z chmurą i ceny live CoinGecko działają tylko w wersji otwartej w Claude.
