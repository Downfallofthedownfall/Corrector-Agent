# Corrector-Agent

[English](README.md) · [简体中文](README.zh-CN.md) · **Deutsch**

Corrector-Agent korrigiert Aufgaben in einem Repository: Es liest eine Abgabe (PDF, Markdown, LaTeX, Jupyter-Notebook, Code …), prüft sie Aufgabe für Aufgabe anhand der Aufgabenstellung und gibt Feedback auf eine von drei Arten:

| Modus | Ergebnis |
|---|---|
| `gui` | Zeigt Textfeedback nur in der Desktop-/Web-GUI an; kopierbar oder als Markdown exportierbar |
| `issue` | Kommentiert mit dem `gh` CLI ein GitHub-Issue oder erstellt ein neues |
| `pr` | Erstellt mit dem `gh` CLI einen Branch und committet den Korrekturbericht; bei Programmieraufgaben können präzise Codeänderungen als separate Commits in denselben PR aufgenommen werden (Push erst nach manueller Bestätigung des Diffs) |

Neben GitHub-Repositorys und lokalen Ordnern kann der Assistent für neue Aufträge Abgabe und Aufgabenblatt von diesem Rechner hochladen. Solche Aufträge werden aus einem privaten lokalen Snapshot korrigiert; das Feedback bleibt in der lokalen GUI.

Code und Notebooks werden direkt als Text gelesen: Zellen, Code und Ausgaben von Notebooks werden von `corrector_extract_text` in Text umgewandelt; es gibt kein Seitenrendering und keine OCR. Nur PDFs und Bilder nehmen den Vision-Pfad.

Geplanter Technologie-Stack:
- **Agent-Laufzeitumgebung**: [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). Die Korrekturlogik ist ein TypeScript-`dsh`-Plugin.
- **Backend**: Node-Dienst, der `dsh` über `@deepseek-ai/dsh-sdk-client` steuert und `gh`-Befehle ausführt.
- **Frontend**: React-GUI.

Jedes Fachgebiet. Unterschiede zwischen Physik, Mathematik, Programmierung, Schreiben usw. stecken in austauschbaren **Domain Packs**.

> Aktueller Stand: Code und Abnahmetests für M0–M3 sind abgeschlossen: Kern-Typen und Berichtsdarstellung, Wrapper für die Befehlsausführung, Domain Packs, `dsh`-Plugin, Feedback-Adapter, HTTP-/WebSocket-Backend, React-GUI (Playwright-End-to-End-Tests bestehen). Eine echte Modellauswertung mit `deepseek-flash` wurde durchgeführt: 3 synthetische Beispiele (OCR-Modus, Ergebnisse in [docs/09](docs/09-roadmap-testing.md)) und 1 echte Physikabgabe (Vision-Modus, Fixture nicht eingecheckt). Noch nicht getestet: Erstkorrektur-Auswertung mit echten Daten, echte Veröffentlichung auf GitHub (benötigt ein Sandbox-Repository). Code-Agents sollten zuerst [`AGENTS.md`](AGENTS.md) lesen.

## Verwendung

Erfordert Node 24+, pnpm 12, git, GitHub CLI (`gh auth login`) sowie eines der beiden:

- **Korrektur mit Bildansicht (empfohlen)**: Poppler (`pdftoppm` / `pdftotext`) + ein bildfähiges Modell `deepseek-flash`. Das xpdf-`pdftotext`, das Git for Windows mitbringt, reicht nicht aus.
- **Reines Textmodell / kein Poppler**: `model.vision: false` + `ocr.adapter: deepseek`, um PDFs direkt über die [DeepSeek OCR API](https://api-docs.deepseek.com/guides/ocr/) zu erkennen (Abrechnung pro Seite, ca. 0,225 USD / 1000 Seiten).

```sh
pnpm install
pnpm build
pnpm corrector doctor          # prüft externe Werkzeuge, Modell, OCR-Konfiguration und von Domain Packs benötigte Python-Pakete (⚠ wirkt sich nur auf das jeweilige Domain Pack aus)
pnpm corrector serve           # GUI: http://127.0.0.1:4317/
pnpm corrector run --repo <owner/repo|path> --submission <path> --assignment <path> --report-lang de --summary-lang zh
```

Der API-Schlüssel für das Modell kann auf der Einstellungsseite der GUI eingegeben werden (wird nur in `secrets.json` im Corrector-Home gespeichert, Rechte 600, wird nie von der API zurückgegeben; hat Vorrang vor Umgebungsvariablen) oder über `DEEPSEEK_API_KEY` bzw. den Credential-Service von `dsh` bereitgestellt werden. Er wird weder ins Repository noch in `config.yaml` geschrieben. Die lokale Konfiguration liegt in `~/.corrector/config.yaml` (Ort über `CORRECTOR_HOME` änderbar), zum Beispiel:

```yaml
model: { provider: deepseek-official, id: deepseek-flash, vision: true, reasoningEffort: high }   # high ist der Kompromiss zwischen Qualität und Geschwindigkeit
defaults: { reportLang: de, summaryLang: zh }
# Nur-Text-Modell:
# model: { id: deepseek-v4-pro, vision: false }
# ocr: { adapter: deepseek }        # purpose: rich_layout_recognition (Standard) | text_recognition
concurrency: 4                      # parallel gerenderte Seiten
```

Die Einstellungen zeigen die Größe des lokalen Caches und können hochgeladene Eingaben, Repository-Checkouts und gerenderte Caches leeren. Auftragsdatensätze, Berichte, Exporte und Einstellungen bleiben erhalten; betroffene Aufträge benötigen ihre Eingaben aber erneut, bevor sie wieder ausgeführt werden können.

## Desktop (Windows)

`Corrector-Setup-<Version>.exe` ist das Installationsprogramm der Electron-Desktop-App (Installation pro Benutzer, wählbares Verzeichnis, legt Verknüpfungen im Startmenü und auf dem Desktop an). Das App-Fenster enthält die vollständige GUI: Der Backend-Dienst wird von derselben `Corrector.exe` im Node-Modus gestartet, lauscht nur auf einem zufälligen Port auf `127.0.0.1` und endet beim Schließen des Fensters; der Renderer hat keine Node-Rechte, externe Links (Issues, PRs) öffnen sich im Standardbrowser. Die Server-Logs liegen unter `%APPDATA%\Corrector\logs\server.log` (Menü „Help → Open server log“). Das Installationsverzeichnis sollte kurz sein (der Standard `%LOCALAPPDATA%\Programs\Corrector` oder etwa `D:\Corrector` ist in Ordnung): Der tiefste Dateipfad in den `dsh`-Abhängigkeiten ist etwa 190 Zeichen lang; der gesamte Pfad darf das Windows-Limit von 260 Zeichen nicht überschreiten.

Bei der ersten Verwendung: DeepSeek-API-Schlüssel unter „Einstellungen“ eingeben; ohne Poppler „Das Modell liest Seitenbilder“ ausschalten und DeepSeek OCR wählen; für Issues / PRs wird zusätzlich die GitHub CLI benötigt und `gh auth login` muss ausgeführt werden.

```sh
pnpm desktop                   # Entwicklung: Hauptprozess bauen und Electron starten (zuerst pnpm build)
pnpm release:desktop [--dir]   # Installationsprogramm → release/desktop/; --dir baut nur win-unpacked
```

## Portable Windows-Version

Die `Corrector-<Version>-win-x64.zip` aus den [Releases](https://github.com/Downfallofthedownfall/Corrector-Agent/releases) läuft nach dem Entpacken sofort, bringt die Node.js-Laufzeit mit und benötigt weder Node noch pnpm separat: Doppelklick auf `Corrector.exe`, der Browser öffnet die GUI; das Konsolenfenster offen lassen, beim Schließen wird die App beendet. CLI-Aufrufe wie `Corrector.exe doctor`, `Corrector.exe run …` funktionieren wie oben.

Selbst bauen (unter Windows): `pnpm release:win`, Ausgabe in `release/`. Beide Builds nutzen `scripts/deploy-server.mjs` zum Bereitstellen der Server-Abhängigkeiten: Die mit `dsh` gelieferten LibreOffice-Komponenten werden entfernt (werden zur Korrektur nicht gebraucht; `--keep-office` behält sie), ebenso Typdeklarationen und Source Maps; übrig bleiben rund 20.000 Dateien.

## Entwicklung

```sh
pnpm lint && pnpm typecheck && pnpm test     # Unit- und Integrationstests
PW_CHANNEL=msedge pnpm e2e                   # GUI-End-to-End (Playwright; CI nutzt chromium)
pnpm --filter @corrector/desktop e2e         # Desktop-Smoke-Test; CORRECTOR_DESKTOP_EXE=<Corrector.exe> testet das gepackte Build
pnpm dev:web                                 # Vite-Entwicklungsserver, zusammen mit `pnpm corrector serve --fake-harness`
pnpm fixtures:build                          # synthetische Beispiel-PDFs aus den Quellen neu erzeugen
pnpm eval [--fixture id] [--model id]        # Regressionsevaluation mit echtem Modell, gibt eine Markdown-Vergleichstabelle aus
CORRECTOR_E2E_REPO=<owner>/<sandbox> pnpm vitest run packages/feedback   # echte GitHub-Integrationstests
```

`corrector serve --fake-harness` ersetzt das Modell durch eine geskriptete Fake-Laufzeit, sodass man den vollständigen GUI-Ablauf kostenlos ausprobieren kann.

| Paket | Inhalt |
|---|---|
| `packages/core` | zod-Schemas, i18n, Berichts- und Zusammenfassungsdarstellung (Filtern, @-Umschreibung, versteckte Marker, Aufteilen überlanger Inhalte), Validierung, Pfadregeln |
| `packages/runner` | externe Befehle: Argument-Arrays, Timeouts (Prozessbaum beenden), Whitelist für Umgebungsvariablen, Ausgabegrenzen, Logging |
| `packages/domain-packs` | Loader für Domain Pack / Course Profile, eingebaut: physics / math / programming / writing |
| `packages/dsh-plugin` | `corrector_*`-Werkzeuge, Systemprompt, Policy-Hooks (alle GitHub-Schreibzugriffe ablehnen), DeepSeek-OCR-Adapter |
| `packages/feedback` | Die Feedback-Modi gui / issue / pr: erst planen, dann ausführen; `planHash`-Prüfung, Idempotenz, Aufteilen, Zurückziehen |
| `apps/server` | Konfiguration, Job-Store, Repository-Cache und Worktrees, Intake, Harness-Treiber, REST- + WebSocket-API, CLI, Evaluation |
| `apps/web` | React-GUI: Job-Liste, Assistent für neue Jobs, Laufansicht, Berichtsprüfung, Veröffentlichungsbestätigung; helles/dunkles Theme |
| `apps/desktop` | Electron-Shell: startet den lokalen Dienst, Single-Instance-Fenster, electron-builder-Installer |
| `fixtures/synthetic` | Synthetische Beispiele (keine personenbezogenen Daten): Quelldateien, erzeugte PDFs, Liste eingepflanzter Fehler |

## Dokumentationsindex

| Dokument | Inhalt |
|---|---|
| [01-overview](docs/01-overview.md) | Ziele, Nicht-Ziele, User Stories, Glossar |
| [02-grading-workflow](docs/02-grading-workflow.md) | **Kern: Korrekturworkflow**, Checklisten je Phase, praktische Erfahrungen |
| [03-architecture](docs/03-architecture.md) | Komponentenaufteilung, DeepSeek-Harness-Integration, Verzeichnisstruktur, Sequenzdiagramme |
| [04-data-model](docs/04-data-model.md) | Typdefinitionen für Job / Finding / Report usw. |
| [05-dsh-plugin](docs/05-dsh-plugin.md) | `dsh`-Plugin: Werkzeugliste, Parameter, Hooks, Konfiguration |
| [06-feedback-modes](docs/06-feedback-modes.md) | Konkrete `gh`-Befehle für die drei Feedback-Modi, Idempotenz und Rollback |
| [07-gui](docs/07-gui.md) | React-Oberfläche, Backend-API / WebSocket-Protokoll |
| [08-security-privacy](docs/08-security-privacy.md) | Prompt-Injection, Berechtigungsfreigaben, Zugangsdaten, Datenschutz |
| [09-roadmap-testing](docs/09-roadmap-testing.md) | Meilensteine, Abnahmekriterien, Regressionstest-Suite |
| [prompts/grader-system-prompt](docs/prompts/grader-system-prompt.md) | Entwurf des Systemprompts für den Korrektur-Agenten |
| [templates/report](docs/templates/report.md) | Berichtsvorlagen (de / zh / en) |
| [domain-packs](docs/domain-packs.md) | Domain-Pack-Format und Beispiele (physics / math / programming / writing) |

## Lizenz

[MIT](LICENSE)
