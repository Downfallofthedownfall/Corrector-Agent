# Programmieren – Übungsblatt 05 (synthetisch)

Abgabe bis zum 21.11.2026, 23:59 Uhr, als Pull Request.

## Aufgabe 1: Statistik (6 P.)

Implementieren Sie in `stats.py`:

- **a)** (2 P.) `mean(values)` – arithmetisches Mittel. Für eine leere Liste soll `ValueError` ausgelöst werden.
- **b)** (3 P.) `median(values)` – Median. Bei gerader Anzahl ist der Median der Mittelwert der beiden mittleren Werte. Für eine leere Liste soll `ValueError` ausgelöst werden. Die Eingabeliste darf nicht verändert werden.
- **c)** (1 P.) `variance(values)` – Stichprobenvarianz (Division durch `n - 1`), mindestens zwei Werte, sonst `ValueError`.

## Aufgabe 2: Tests (2 P.)

Schreiben Sie in `test_stats.py` pytest-Tests, die alle Randfälle abdecken. Alle Tests müssen durchlaufen.
