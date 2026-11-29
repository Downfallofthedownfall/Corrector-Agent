"""Statistik-Funktionen (synthetische Abgabe; Fehler sind absichtlich eingebaut)."""


def mean(values):
    if not values:
        raise ValueError("leere Liste")
    return sum(values) / len(values)


def median(values):
    # TODO: Randfälle prüfen
    values.sort()
    n = len(values)
    mid = n // 2
    if n % 2 == 1:
        return values[mid]
    return values[mid]


def variance(values):
    if len(values) < 2:
        raise ValueError("mindestens zwei Werte")
    m = mean(values)
    return sum((v - m) ** 2 for v in values) / (len(values) - 1)
