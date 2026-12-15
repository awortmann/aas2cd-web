# aas2cd-web: Verwaltungsschale → Klassen- und Objektdiagramm im Browser

Eine kleine Web-Oberfläche für [aas2cd](https://github.com/awortmann/aas2cd). Links fügt man eine
Verwaltungsschale (AAS V3.0 oder V3.1) ein, rechts erscheinen das UML/P-Klassendiagramm (CD4Code)
und, sofern die AAS Instanzwerte enthält, das Objektdiagramm (OD4Development). Beide lassen sich
herunterladen. Darunter steht das Protokoll der Übersetzung, filterbar nach DEBUG, INFO, WARN und
ERROR.

- **Eingabe:** JSON oder XML direkt ins Textfeld, oder eine `.json`-, `.xml`- bzw. `.aasx`-Datei
  öffnen bzw. hineinziehen. Das Eingabefeld hat Zeilennummern. Beim Tippen wird nach einer kurzen
  Pause automatisch übersetzt; `Strg`/`⌘` + `Enter` übersetzt sofort.
- **Optionen:** Diagrammname, Paket und die Schalter der aas2cd-Kommandozeile
  (`--no-shells`, `--no-semantic-ids`, `--no-merge`, `--no-documentation`, `--merge-instances`,
  `--no-validate`) sowie „AAS-Eingabe prüfen“ (an; aus entspricht `--no-input-check`).
- **Ausgabe:** beide Diagramme mit Validierungsergebnis von MontiCore, Kopieren und Download als
  `<Name>.cd` bzw. `<Name>.od`.
- **Grafik:** Klassen- und Objektdiagramm zusätzlich als Bild, gerendert von aas2cd mit PlantUML
  (wie `--svg` und `--od-svg`). Jeder Kasten schaltet zwischen Text und Grafik um; die Grafik
  lässt sich zoomen, in einem neuen Tab öffnen und als `.svg` herunterladen. Die Detailstufe
  (kompakt oder ausführlich wie `--plantuml-detail`) wählt man in der Grafik oder unter
  Optionen. Eine Zeile unter der Leiste sagt, was die Grafik weglässt (semanticIds, Unit-IDs,
  lange Stereotyp-Werte, Dokumentation von Attributen; im Objektdiagramm gekürzte Werte mit
  „…“); vollständig ist immer der Text. Ist eine Grafik breiter oder höher als 20.000 px,
  zeigt die Seite statt des Bildes einen Hinweis mit „Trotzdem anzeigen“ und eine Warnung im
  Protokoll: Die Grafik ist dann vollständig, aber eingepasst nicht lesbar (das
  Objektdiagramm von R. STAHL mit 316 Objekten wird über 100.000 px breit). Objekte lässt die
  Grafik nie weg.
- **Protokoll:** die Übersetzungshinweise, die die Kommandozeile auf stderr schreibt (WARN), die
  Befunde der MontiCore-Validierung (WARN/ERROR), Kennzahlen (INFO) und Laufzeiten, Optionen und
  Versionen (DEBUG). Die Seite startet immer mit INFO. Meldungen zu einer bestimmten Zeile
  enden mit einem Link wie „→ OD, Zeile 31“: Er schaltet auf die Textansicht und springt zur
  Zeile. Die Textansicht hat Zeilennummern; Zeilen mit einer Warnung oder einem Fehler tragen
  einen roten Marker am Rand und sind rot hinterlegt, der Tooltip zeigt die Meldung.
  MontiCore-Befunde bringen ihre Zeile mit; Hinweise von aas2cd werden über den Objekt- bzw.
  Klassennamen der Zeile zugeordnet, sofern er eindeutig ist. Die angezeigten Einträge lassen
  sich als Textdatei `aas2cd-protokoll-<Datum>-<Uhrzeit>.txt` herunterladen.
- **Prüfung der Eingabe:** aas2cd (ab 0.5.0) prüft die AAS vor der Übersetzung gegen das
  JSON-Schema des Metamodells, die Constraints (AASd-002, AASd-022, AASd-108, AASd-109, eindeutige
  ids, ab 0.6.0 auch die Schlüsselketten von Referenzen, AASd-121 bis AASd-128 und AASd-133) und
  die Werte (passend zum `valueType`, `min` ≤ `max`). Die Befunde stehen im Protokoll als „Eingabe:
  <Elementpfad>: <Meldung> [<Regel>]“ (Fehler als ERROR, Warnungen wie leere Listen und leere
  Texte einer Sprache als WARN) und enden mit „→ Eingabe, Zeile 12“. Im Eingabefeld sind die
  Zeilen markiert: rot bei Fehlern, grau bei Warnungen; der Tooltip über der Zeilennummer zeigt
  die Meldungen, ein Klick darauf oder auf den Link im Protokoll springt zur Zeile und markiert
  sie. Auch Syntaxfehler (JSON oder XML nicht lesbar) zeigen so ihre Zeile. Übersetzt wird trotz
  Befunden. Die Markierungen verschwinden, sobald man den Text ändert, und kommen mit der nächsten
  Übersetzung neu. Bei AASX gibt es keine Zeilen, nur den Elementpfad.

## Aufbau

```
web/        statische Seite (HTML, CSS, JavaScript ohne Build-Schritt) → GitHub Pages
server/     Java-21-Dienst auf dem HTTP-Server des JDK, ruft aas2cd als Bibliothek auf → Cloud Run
Dockerfile  Container für Cloud Run: aas2cd-Release-Jar (mit SHA-256-Prüfung) + Dienst
```

Der Dienst hat außer aas2cd keine Abhängigkeiten. Er nutzt die öffentliche API von aas2cd
(`AasLoader`, `InputChecker`, `InputFinding`, `AasToCdTranslator`, `CdPrinter`, `OdPrinter`,
`PlantUmlPrinter`, `OdPlantUmlPrinter`, `SvgRenderer`, `CdValidator`, `OdValidator`) und bindet
das ausführbare Jar eines GitHub-Releases ein; Jackson kommt aus diesem Jar mit.

### API

| Endpunkt | Bedeutung |
|---|---|
| `POST /api/translate` | Rumpf: die AAS (JSON, XML oder AASX-Bytes). Query-Parameter: `fileName`, `name`, `package`, `shells`, `semanticIds`, `merge`, `documentation`, `mergeInstances`, `checkInput`, `validate` (jeweils `true`/`false`), `graphics` (`none`, `compact` oder `detailed`, Standard `none`). Antwort: JSON mit `ok`, `aas2cd` (Version), `diagramName`, `cd`, `cdValid`, `od`, `odValid`, `cdSvg`, `odSvg` (SVG oder `null`), `log` (Einträge mit `ms`, `level`, `message`, bei Bezug auf eine Zeile zusätzlich `diagram` (`cd` oder `od` für die Diagramme, `aas` für die Eingabe), `line` und, von MontiCore und der Eingabeprüfung, `column`). Kommt eine zweite Übersetzung desselben Clients vor Ablauf der Sperre, antwortet der Dienst mit `429`, `Retry-After` und `retryAfterMs`. Fehler (`400` leere Eingabe, `413` größer als `MAX_UPLOAD_MB`, `429`, `500`) liefern `ok: false`, `error` und ein `log` mit dem Eintrag |
| `GET /api/health` | `{"status":"ok","aas2cd":"0.6.1","rateLimitSeconds":10}` |

```bash
curl -s --data-binary @web/examples/milling-machine.json "http://localhost:8080/api/translate?fileName=milling-machine.json"
```

### Umgebungsvariablen des Dienstes

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `8080` | Port (setzt Cloud Run) |
| `ALLOWED_ORIGINS` | `*` | erlaubte Origins für CORS, kommagetrennt, z. B. `https://awortmann.github.io` |
| `MAX_UPLOAD_MB` | `20` | größte Eingabe |
| `GRAPHICS_MAX_ELEMENTS` | `1000` | größere Diagramme (Klassen und Enums bzw. Objekte) werden nicht gerendert, als Schutz vor sehr großen Eingaben; ob eine Grafik lesbar ist, entscheidet die Seite nach ihrer Größe |
| `RATE_LIMIT_SECONDS` | `10` | höchstens eine Übersetzung pro Client (IP-Adresse) und so vielen Sekunden; `0` schaltet die Sperre ab. Die Seite zeigt die Wartezeit als Countdown auf dem Button und holt eine Übersetzung, die in die Sperre fällt, danach nach. Der Zähler liegt im Speicher je Instanz: bei zwei Cloud-Run-Instanzen sind im ungünstigsten Fall zwei Übersetzungen pro Sperrzeit möglich |
| `THREADS` | `4` | parallele Anfragen; MontiCore-Validierungen laufen ohnehin nacheinander |
| `WEB_ROOT` | – | liefert zusätzlich die Seite aus diesem Ordner aus; lokal zum Testen, `scripts/deploy-cloudrun.sh` setzt es auch auf Cloud Run (`/app/web`), dort ohne Handbuch |

## Lokal starten

Mit JDK 21 oder neuer, ohne Docker:

```bash
scripts/dev.sh
```

Das Skript lädt einmalig das aas2cd-Jar, kompiliert den Dienst und liefert API und Seite unter
<http://localhost:8080> aus. Alternativ mit Docker:

```bash
docker build -t aas2cd-web .
```

```bash
docker run --rm -p 8080:8080 -e WEB_ROOT=/app/web aas2cd-web
```

## Veröffentlichen

### 1. Cloud Run (Übersetzungsdienst)

Einmalig: ein Google-Cloud-Projekt mit Abrechnungskonto anlegen (für das kostenlose Kontingent
nötig) und die [gcloud CLI](https://cloud.google.com/sdk/docs/install) installieren.

```bash
gcloud auth login
```

```bash
gcloud config set project <projekt-id>
```

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
```

In Projekten neuerer Organisationen bekommt das Standard-Dienstkonto, mit dem Cloud Build
baut, keine Rechte mehr automatisch. Es braucht die Rolle *Cloud Run Builder*:

```bash
PROJECT_NUMBER=$(gcloud projects describe "$(gcloud config get-value project)" --format='value(projectNumber)')
gcloud projects add-iam-policy-binding "$(gcloud config get-value project)" --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" --role=roles/run.builder
```

Dann bauen und ausrollen; der Origin ist die Adresse der GitHub-Pages-Seite. Das Skript macht
den Dienst mit `--no-invoker-iam-check` öffentlich, weil neuere Organisationen eine Freigabe
für `allUsers` per Richtlinie verbieten:

```bash
ALLOWED_ORIGINS=https://awortmann.github.io scripts/deploy-cloudrun.sh
```

Für spätere Updates (gcloud angemeldet) fasst `scripts/deploy.sh` das zusammen: Es rollt mit
Projekt und Dienst `aas2cd-web`, Region `europe-west1` und Origin `https://awortmann.github.io`
aus (jeweils per Umgebungsvariable `PROJECT`, `REGION`, `SERVICE`, `ALLOWED_ORIGINS` änderbar)
und prüft danach über `/api/health`, dass der Dienst die aas2cd-Version aus dem `Dockerfile`
meldet; sonst endet es mit Exit-Code 1.

```bash
scripts/deploy.sh
```

Beide Skripte geben die Adresse des Dienstes aus (`https://aas2cd-web-….run.app`). Die
Einstellungen halten den Dienst im kostenlosen Kontingent von Cloud Run, solange er wenig
genutzt wird: keine dauerhaft laufende Instanz (`--min-instances 0`), höchstens zwei Instanzen,
1 GiB Speicher, CPU nur während Anfragen. Nach Leerlauf dauert die erste Anfrage daher einige
Sekunden (Kaltstart); die Seite zeigt das an und weckt den Dienst schon beim Laden. Ein im
Docker-Build erzeugtes CDS-Archiv verkürzt den Kaltstart.

Empfehlenswert: ein Budget mit Benachrichtigung im Abrechnungskonto und eine Cleanup-Policy für
alte Images in der Artifact Registry (das kostenlose Kontingent dort sind 0,5 GB).

**Automatisch per GitHub Actions** (`.github/workflows/cloudrun.yml`, bei Änderungen an
`server/`, `Dockerfile` oder `web/examples/`): braucht Workload Identity Federation zwischen
GitHub und Google Cloud, siehe
[google-github-actions/auth](https://github.com/google-github-actions/auth#preferred-direct-workload-identity-federation),
und im Repository die Variablen `GCP_PROJECT_ID`, `GCP_REGION`, `ALLOWED_ORIGINS` sowie die
Secrets `GCP_WORKLOAD_IDENTITY_PROVIDER` und `GCP_SERVICE_ACCOUNT`. Der manuelle Weg oben reicht
aber völlig.

### 2. GitHub Pages (Oberfläche)

1. Im Repository unter *Settings → Pages* als Quelle **GitHub Actions** wählen.
2. Unter *Settings → Secrets and variables → Actions → Variables* die Variable
   `AAS2CD_API_URL` auf die Adresse des Cloud-Run-Dienstes setzen.
3. Den Workflow *Pages* starten (oder etwas unter `web/` ändern und pushen).

Der Workflow schreibt die Adresse in `web/config.js` und veröffentlicht den Ordner `web/`. Dazu
legt er das Handbuch der aas2cd-Version aus dem `Dockerfile` unter `web/handbuch/` ab; die Seite
verlinkt es als <https://awortmann.github.io/aas2cd-web/handbuch/>. Das Handbuch kommt aus dem
aas2cd-Release (`aas2cd-<version>-handbuch.html`, Prüfsumme wird geprüft); Releases vor 0.3.0
haben keins, dann nimmt der Workflow `docs/handbuch/index.html` am Tag der Version. Ändert sich
das `Dockerfile`, baut der Workflow die Seite neu. Lokal (`scripts/dev.sh`) fehlt das Handbuch;
der Link führt dort ins Leere.

## aas2cd aktualisieren

Im `Dockerfile` `AAS2CD_VERSION` und `AAS2CD_SHA256` auf das neue Release setzen (die Prüfsumme
steht als `.sha256`-Datei am Release). `scripts/dev.sh` liest beide Werte von dort. Mit dem
Push veröffentlicht der Workflow *Pages* auch das Handbuch der neuen Version. Den Dienst auf Cloud
Run rollt danach `scripts/deploy.sh` neu aus (prüft die Version über `/api/health`), sofern der
Workflow *Cloud Run* nicht eingerichtet ist.

## Beispiele

Die Beispiele im Auswahlfeld liegen unter `web/examples/` und sind in `EXAMPLES` in
`web/app.js` eingetragen, jeweils mit Quelle; die Seite zeigt die Quelle als Link über dem
Eingabefeld an.

| Datei | Inhalt | Quelle |
|---|---|---|
| `milling-machine.json` | Fräsmaschine, zwei Shells, Instanzwerte | selbst erstellt, aas2cd-Testfall [T6](https://github.com/awortmann/aas2cd/tree/v0.3.0/src/test/resources/t06-instanzmodell-fraesmaschine) |
| `nameplate-3-0-3.json` | IDTA 02006-3-0-3 Digital Nameplate (Template) | [admin-shell-io/submodel-templates](https://github.com/admin-shell-io/submodel-templates/tree/main/published/Digital%20nameplate/3/0/3), unverändert |
| `r-stahl-is1-cpu-279953.json` | R. STAHL IS1+ CPU-Modul 9442/32, Seriennr. 10003506595 (Instanz) | [R. STAHL Digital Twin](https://dt.r-stahl.com/de-DE/10003506595/3540D): `aasx/data.json` aus dem AASX-Download, nur neu formatiert (ohne die PDFs und Bilder des Pakets) |
| `ruhrgetriebe-messe-demo.xml` | RUHRGETRIEBE Messe-Demo im XML-Format: Shell, Nameplate und TechnicalData mit Instanzwerten (fiktive Produktdaten), ergibt Klassen- und Objektdiagramm | [RUHRGETRIEBE AAS-Viewer-Demo](https://www.ruhrgetriebe.de/en/product-overview/aas-viewer-demo/): `aasx/messe-demo.aas.xml` aus der AASX-Demodatei, unverändert |
| `wago-221-412.json` | WAGO 221-412 Verbindungsklemme: Nameplate, TechnicalData, CarbonFootprint, ContactInformation | [WAGO AAS Viewer](https://aas.wago.com/aasviewer?aasSearch=221-412&aas=https://c1.api.wago.com/smartservice-aas/shells/aHR0cHM6Ly93YWdvLmNvbS9pZHMvYWFzLzIyMS00MTI): Shell und Submodelle über dessen öffentliche Schnittstelle `https://c1.api.wago.com/smartservice-aas/` zu einer Umgebung zusammengesetzt, ohne Concept Descriptions |

## Lizenz

MIT, siehe [LICENSE](LICENSE). Für die Beispieldateien gelten die Bedingungen ihrer Quellen.
