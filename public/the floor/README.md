# Materiały The Floor

| Kategoria | Plik | Zestaw |
| --- | --- | --- |
| Znajome twarze | `znajome-twarze/znane_twarze_z_obrazami.json` | 29 obrazów osadzonych |
| Lokalne miejsca | `lokalne-miejsca/miejsca.json` | 49 lokalnych zdjęć WebP i odwołania do źródeł |
| Loga | `loga/logotypy_the_floor_poprawione_id.json` | 34 osadzone grafiki |
| Czytanie od tyłu | `od_tylu/od_tylu.json` | 48 zagadek tekstowych |
| Działania | `działania/The_Floor_DZIALANIA_100_z_obrazami.json` | 100 prostych działań |
| Rebusy | `rebus/rebusy.json` | 28 lokalnych grafik |
| Politycy | `politycy/politycy_the_floor.json` | 50 przygotowanych portretów WebP |
| O nich było głośno w 2026 | `osoby/The_Floor_2026_osoby.json` | 30 osadzonych zdjęć JPEG |
| Państwa po obrazach | `państwa/The_Floor_panstwa_po_obrazach.json`, `panstwa po obrazach/The_Floor_panstwa_po_obrazach.json` | Jeden zestaw 30 osadzonych zdjęć JPEG |
| Państwa po stolicach | `stolice/The_Floor_stolice.json` | 30 osadzonych plansz PNG |

Serwer przeszukuje wszystkie podfoldery. Pusty folder `potrawy` będzie widoczny w grze po dodaniu zestawu JSON. Plik może zawierać tablicę pozycji lub obiekt z polem `items` i opcjonalnymi polami `category`, `categoryId`, `title` oraz `instructions` albo `description`. Identyfikator pochodzi z `categoryId`, znanego aliasu, pola `category` lub względnej ścieżki JSON. Ustaw `categoryId`, jeśli nazwa kategorii albo ścieżka pliku może się zmienić. `title` pozwala nadać nowemu zestawowi krótszy tytuł wyświetlany na planszy. Dwie kopie tego samego zestawu z tym samym identyfikatorem tworzą jeden pojedynek. Różne zestawy ze wspólnym identyfikatorem zgłaszają błąd w panelu prowadzącego.

Serwer zapisuje klucz pozycji według pierwszego dostępnego pola w kolejności `stableId`, `id`, `n`, a gdy ich brakuje, według numeru pozycji w pliku. Loga używają `stableId`, aby zachować klucze grafik po zmianie numeracji. Lokalne miejsca używają numerów plików zdjęć jako `n`. Zapisane pojedynki w obu kategoriach pomijają usunięte karty z zachowaniem kolejności pozostałych.

Pole `image` lub `photo` przyjmuje ścieżkę względem pliku JSON, ścieżkę zaczynającą się od `/the floor/`, osadzone dane base64 albo dozwolone źródło HTTPS. Obsługiwane formaty to PNG, JPEG, WebP, AVIF i GIF. Portrety pobrano z PageImages Wikipedii. `imageLookup` zachowuje tytuły artykułów, a `imageSourceUrl` wskazuje oryginał na Wikimedia Commons. Zdjęcia miejsc zachowują własne pola źródła. Grafiki są podawane pod neutralnym skrótem. Źródłowe JSON-y oraz odpowiedzi są odczytywane po stronie serwera.

`expression` i `display` określają planszę tekstową. Działania mają jedno dodawanie, odejmowanie albo mnożenie do 10 × 10. `answer` lub `name` pozostaje odpowiedzią prowadzącego.

Serwer tworzy wersjonowaną listę unikatowych grafik. Prowadzący widzi brakujące pozycje po nazwie kategorii i ID. Klienci dekodują grafiki przed rozpoczęciem pojedynku i używają tych samych adresów w trakcie gry. Po edycji materiałów zrestartuj lokalny serwer albo wdróż nową wersję.
