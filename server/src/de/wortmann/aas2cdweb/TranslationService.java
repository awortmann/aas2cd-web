package de.wortmann.aas2cdweb;

import com.fasterxml.jackson.databind.JsonNode;
import de.se_rwth.commons.logging.Finding;
import de.wortmann.aas2cd.AasLoader;
import de.wortmann.aas2cd.AasToCdTranslator;
import de.wortmann.aas2cd.AasToCdTranslator.NamedEnvironment;
import de.wortmann.aas2cd.CdPrinter;
import de.wortmann.aas2cd.CdValidator;
import de.wortmann.aas2cd.InputChecker;
import de.wortmann.aas2cd.InputFinding;
import de.wortmann.aas2cd.OdPlantUmlPrinter;
import de.wortmann.aas2cd.OdPrinter;
import de.wortmann.aas2cd.OdValidator;
import de.wortmann.aas2cd.PlantUmlPrinter;
import de.wortmann.aas2cd.SvgRenderer;
import de.wortmann.aas2cd.model.CdModel;
import de.wortmann.aas2cd.model.OdModel;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Properties;
import java.util.function.Supplier;
import java.util.stream.Stream;

/**
 * Runs the aas2cd pipeline for one AAS environment: load, translate, print and validate the
 * class diagram and, if the AAS contains instance values, the object diagram. Everything the
 * command line prints on stderr goes into the {@link RequestLog} instead.
 */
final class TranslationService {

  /**
   * A translation request.
   *
   * @param fileName name of the input, used for format detection and provenance
   * @param content the AAS environment as JSON, XML or AASX
   * @param diagramName name of the class diagram; blank derives it from the AAS
   * @param packageName package of the diagrams; blank for none
   * @param options translation options
   * @param checkInput whether to check the AAS against the metamodel (aas2cd's input check)
   * @param validate whether to validate the diagrams with MontiCore
   * @param graphics level of detail of the SVG graphics; null for none
   */
  record Request(String fileName, byte[] content, String diagramName, String packageName,
      AasToCdTranslator.Options options, boolean checkInput, boolean validate,
      PlantUmlPrinter.Detail graphics) {}

  /**
   * The result of a translation.
   *
   * @param ok whether the AAS could be translated at all
   * @param diagramName name of the generated diagram
   * @param cd the class diagram (CD4Code), null if not ok
   * @param cdValid whether the class diagram is valid; null if not validated
   * @param od the object diagram (OD4Development), null without instance values
   * @param odValid whether the object diagram is valid; null if none or not validated
   * @param graphics the class and object diagram as SVG, both null if not requested
   * @param log the log of this request
   */
  record Result(boolean ok, String diagramName, String cd, Boolean cdValid, String od,
      Boolean odValid, Graphics graphics, List<RequestLog.Entry> log) {

    Result(boolean ok, String diagramName, List<RequestLog.Entry> log) {
      this(ok, diagramName, null, null, null, null, Graphics.NONE, log);
    }
  }

  /**
   * SVG graphics of the diagrams.
   *
   * @param cd the class diagram, null if not rendered
   * @param od the object diagram, null if none or not rendered
   */
  record Graphics(String cd, String od) {
    static final Graphics NONE = new Graphics(null, null);
  }

  static final String VERSION = readVersion();

  /**
   * Diagrams with more classes and enums, or objects, than this are not rendered, as a guard
   * against very large inputs. Whether a rendered picture is readable the web page decides from
   * its size. Set with {@code GRAPHICS_MAX_ELEMENTS}.
   */
  private static final int MAX_GRAPHIC_ELEMENTS = Integer.parseInt(
      Optional.ofNullable(System.getenv("GRAPHICS_MAX_ELEMENTS")).filter(v -> !v.isBlank())
          .orElse("1000"));

  /** PlantUML's layout is not known to be thread-safe; render one diagram at a time. */
  private static final Object RENDER_LOCK = new Object();

  Result translate(Request request) {
    RequestLog log = new RequestLog();
    log.debug("aas2cd " + VERSION + ", Java " + Runtime.version());
    log.debug("Eingabe " + request.fileName() + ": " + request.content().length + " Bytes, Format "
        + guessFormat(request.fileName(), request.content()));
    log.debug("Optionen: " + request.options() + ", Eingabeprüfung "
        + (request.checkInput() ? "an" : "aus") + ", Validierung "
        + (request.validate() ? "an" : "aus"));

    JsonNode environment;
    try {
      environment = AasLoader.load(request.fileName(), request.content());
    } catch (IOException e) {
      // aas2cd turns the parser's message into a finding with the line and column of the input
      Optional<InputFinding> finding = InputChecker.ofLoadError(request.fileName(), e);
      String message = finding.map(InputFinding::message).orElse(String.valueOf(e.getMessage()))
          // Jackson hides the source but still says so; keep only line and column
          .replaceAll("Source: REDACTED \\(`[^`]*` disabled\\); ", "");
      log.add(RequestLog.Level.ERROR, "Die Eingabe ist keine lesbare Verwaltungsschale: "
          + message, finding.map(TranslationService::inputLocation).orElse(null));
      return new Result(false, null, log.entries());
    } catch (RuntimeException e) {
      log.error("Fehler beim Einlesen: " + e);
      return new Result(false, null, log.entries());
    }
    if (!environment.isObject()) {
      log.error("Die Eingabe ist kein AAS-Environment (erwartet ein JSON-Objekt mit "
          + "assetAdministrationShells, submodels oder conceptDescriptions).");
      return new Result(false, null, log.entries());
    }
    log.info("Eingelesen: " + count(environment, "assetAdministrationShells")
        + " Verwaltungsschale(n), " + count(environment, "submodels") + " Submodell(e), "
        + count(environment, "conceptDescriptions") + " Concept Description(s)");
    if (request.checkInput()) {
      checkInput(log, request.fileName(), request.content(), environment);
    }

    String name = diagramName(request.diagramName(), request.fileName(), environment);
    String pkg = blankToNull(request.packageName());
    log.debug("Diagrammname " + name + (pkg == null ? "" : ", Paket " + pkg));

    AasToCdTranslator.Translation translation;
    try {
      translation = new AasToCdTranslator(request.options())
          .translateAll(name, pkg, List.of(new NamedEnvironment(request.fileName(), environment)));
    } catch (RuntimeException e) {
      log.error("Die Übersetzung ist fehlgeschlagen: " + e);
      return new Result(false, name, log.entries());
    }
    CdModel cd = translation.classDiagram();
    String cdText = CdPrinter.print(cd);
    log.info("Klassendiagramm erzeugt: " + cd.classes().size() + " Klassen, " + cd.enums().size()
        + " Enums, " + cd.associations().size() + " Assoziationen");
    cd.warnings.forEach(w -> log.add(RequestLog.Level.WARN, "Hinweis: " + w,
        DiagramLines.ofClassDiagramHint(cdText, w)));

    Optional<OdModel> od = translation.objectDiagram();
    String odText = null;
    if (od.isPresent()) {
      odText = OdPrinter.print(od.get(), cd.sources);
      log.info("Objektdiagramm erzeugt: " + od.get().objects.size() + " Objekte, "
          + od.get().links.size() + " Links");
      String printedOd = odText;
      od.get().warnings.forEach(w -> log.add(RequestLog.Level.WARN,
          "Hinweis zum Objektdiagramm: " + w, DiagramLines.ofObjectDiagramHint(printedOd, w)));
    } else {
      log.info("Die AAS enthält keine Instanzwerte, daher kein Objektdiagramm.");
    }

    Graphics graphics = request.graphics() == null ? Graphics.NONE
        : render(log, cd, od.orElse(null), request.graphics());

    if (!request.validate()) {
      log.debug("Fertig nach " + log.elapsed() + " ms (ohne Validierung)");
      return new Result(true, name, cdText, null, odText, null, graphics, log.entries());
    }
    return validate(log, name, cd, cdText, od, odText, graphics);
  }

  /**
   * Checks the AAS against the metamodel and logs every finding with its line in the input
   * (JSON and XML; AASX findings name the element only). Translation goes on regardless.
   */
  private static void checkInput(RequestLog log, String fileName, byte[] content,
      JsonNode environment) {
    long t = log.elapsed();
    List<InputFinding> findings;
    try {
      findings = InputChecker.check(fileName, content, environment);
    } catch (RuntimeException e) {
      log.warn("Die Prüfung der Eingabe ist fehlgeschlagen: " + e);
      return;
    }
    for (InputFinding f : findings) {
      log.add(f.isError() ? RequestLog.Level.ERROR : RequestLog.Level.WARN,
          "Eingabe: " + (f.element().isEmpty() ? "" : f.element() + ": ") + f.message()
              + " [" + f.rule() + "]",
          inputLocation(f));
    }
    long errors = findings.stream().filter(InputFinding::isError).count();
    long warnings = findings.size() - errors;
    if (findings.isEmpty()) {
      log.info("Eingabe geprüft: entspricht dem AAS-Metamodell.");
    } else {
      log.add(errors > 0 ? RequestLog.Level.ERROR : RequestLog.Level.WARN, "Eingabe geprüft: "
          + errors + " Fehler, " + warnings + " Warnung" + (warnings == 1 ? "" : "en") + "."
          + (errors > 0 ? " Übersetzt wird trotzdem." : ""));
    }
    log.debug("Eingabeprüfung: " + (log.elapsed() - t) + " ms");
  }

  /** The line of the input a finding is about; null if it has none (AASX). */
  private static RequestLog.Location inputLocation(InputFinding finding) {
    return finding.line() > 0
        ? new RequestLog.Location("aas", finding.line(), finding.column())
        : null;
  }

  /** Renders both diagrams as SVG with PlantUML, as aas2cd's --svg and --od-svg do. */
  private static Graphics render(RequestLog log, CdModel cd, OdModel od,
      PlantUmlPrinter.Detail detail) {
    int cdElements = cd.classes().size() + cd.enums().size();
    String cdSvg = cdElements > MAX_GRAPHIC_ELEMENTS
        ? skip(log, "Klassendiagramm", cdElements + " Klassen und Enums")
        : svg(log, "Klassendiagramm", () -> PlantUmlPrinter.print(cd, detail));
    String odSvg = null;
    if (od != null) {
      odSvg = od.objects.size() > MAX_GRAPHIC_ELEMENTS
          ? skip(log, "Objektdiagramm", od.objects.size() + " Objekte")
          : svg(log, "Objektdiagramm", () -> OdPlantUmlPrinter.print(od, cd.sources, detail));
    }
    return new Graphics(cdSvg, odSvg);
  }

  private static String skip(RequestLog log, String what, String size) {
    log.warn("Keine Grafik für das " + what + ": " + size + " sind mehr als "
        + MAX_GRAPHIC_ELEMENTS + ".");
    return null;
  }

  private static String svg(RequestLog log, String what,
      Supplier<String> plantUml) {
    long t = log.elapsed();
    try {
      String text = plantUml.get();
      String svg;
      synchronized (RENDER_LOCK) {
        svg = SvgRenderer.render(text);
      }
      log.debug("Grafik " + what + ": " + text.length() + " Zeichen PlantUML, "
          + svg.length() / 1024 + " KB SVG in " + (log.elapsed() - t) + " ms");
      return svg;
    } catch (IOException | RuntimeException e) {
      log.warn("Die Grafik für das " + what + " ließ sich nicht erzeugen: " + e);
      return null;
    }
  }

  /** Validates both diagrams with MontiCore; the object diagram needs the CD's symbol file. */
  private Result validate(RequestLog log, String name, CdModel cd, String cdText,
      Optional<OdModel> od, String odText, Graphics graphics) {
    Path folder = null;
    try {
      long t = log.elapsed();
      CdValidator.Result cdResult;
      if (od.isPresent()) {
        folder = Files.createTempDirectory("aas2cd-web");
        Path symbols = folder.resolve(od.get().classDiagram.replace('.', '/') + ".cdsym");
        Files.createDirectories(symbols.getParent());
        cdResult = CdValidator.validateAndStoreSymbols(cdText, symbols);
      } else {
        cdResult = CdValidator.validate(cdText);
      }
      report(log, "Klassendiagramm", "cd", cdResult.findings());
      boolean cdValid = cdResult.isValid();
      log.add(cdValid ? RequestLog.Level.INFO : RequestLog.Level.ERROR, cdValid
          ? "Klassendiagramm ist gültiges CD4Code (MontiCore-Parser und CoCos)."
          : "Das erzeugte Klassendiagramm ist kein gültiges CD4Code.");
      log.debug("CD-Validierung: " + (log.elapsed() - t) + " ms");

      Boolean odValid = null;
      if (od.isPresent()) {
        t = log.elapsed();
        OdValidator.Result odResult = OdValidator.validate(odText, folder);
        report(log, "Objektdiagramm", "od", odResult.findings());
        odValid = odResult.isValid();
        log.add(odValid ? RequestLog.Level.INFO : RequestLog.Level.ERROR, odValid
            ? "Objektdiagramm ist gültiges OD4Development."
            : "Das erzeugte Objektdiagramm ist kein gültiges OD4Development.");
        log.debug("OD-Validierung: " + (log.elapsed() - t) + " ms");
      }
      log.debug("Fertig nach " + log.elapsed() + " ms");
      return new Result(true, name, cdText, cdValid, odText, odValid, graphics, log.entries());
    } catch (IOException | RuntimeException e) {
      log.error("Die Validierung ist fehlgeschlagen: " + e);
      return new Result(true, name, cdText, null, odText, null, graphics, log.entries());
    } finally {
      deleteQuietly(folder);
    }
  }

  /** MontiCore findings, with the line and column MontiCore reports in the diagram text. */
  private static void report(RequestLog log, String what, String diagram, List<Finding> findings) {
    for (Finding f : findings) {
      RequestLog.Location location = f.getSourcePosition()
          .filter(p -> p.getLine() > 0)
          .map(p -> new RequestLog.Location(diagram, p.getLine(), p.getColumn()))
          .orElse(null);
      log.add(f.isError() ? RequestLog.Level.ERROR : RequestLog.Level.WARN, what + ": " + f,
          location);
    }
  }

  /**
   * The diagram name: the requested one, else the name of an uploaded file, else the idShort of
   * the first shell or submodel. Made a valid identifier in all cases.
   */
  static String diagramName(String requested, String fileName, JsonNode environment) {
    String name = blankToNull(requested);
    if (name == null && fileName != null && !fileName.startsWith(Server.TEXT_INPUT)) {
      name = fileName.replaceFirst("\\.[^.]*$", "");
    }
    if (name == null) {
      name = Stream.of("assetAdministrationShells", "submodels")
          .map(key -> environment.path(key).path(0).path("idShort").asText(""))
          .filter(s -> !s.isBlank()).findFirst().orElse("Model");
    }
    return identifier(name);
  }

  /**
   * A MontiCore name in upper camel case: {@code milling-machine} becomes
   * {@code MillingMachine}.
   */
  static String identifier(String name) {
    StringBuilder id = new StringBuilder();
    for (String part : name.split("[^A-Za-z0-9]+")) {
      if (!part.isEmpty()) {
        id.append(Character.toUpperCase(part.charAt(0))).append(part.substring(1));
      }
    }
    if (id.isEmpty() || !Character.isJavaIdentifierStart(id.charAt(0))) {
      id.insert(0, "Model");
    }
    return id.toString();
  }

  private static String guessFormat(String fileName, byte[] content) {
    String lower = fileName.toLowerCase(Locale.ROOT);
    if (lower.endsWith(".aasx") || content.length >= 2 && content[0] == 'P' && content[1] == 'K') {
      return "AASX";
    }
    String head = new String(content, 0, Math.min(content.length, 64), StandardCharsets.UTF_8)
        .replace("﻿", "").stripLeading();
    return lower.endsWith(".xml") || head.startsWith("<") ? "XML" : "JSON";
  }

  private static int count(JsonNode environment, String key) {
    return environment.path(key).size();
  }

  private static String blankToNull(String s) {
    return s == null || s.isBlank() ? null : s.strip();
  }

  private static void deleteQuietly(Path folder) {
    if (folder == null) {
      return;
    }
    try (Stream<Path> paths = Files.walk(folder)) {
      paths.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
    } catch (IOException e) {
      // a temporary folder left behind is harmless
    }
  }

  private static String readVersion() {
    // aas2cd.properties exists only in newer aas2cd builds; the Maven metadata in every jar.
    for (String resource : new String[] {"/aas2cd.properties",
        "/META-INF/maven/de.wortmann/aas2cd/pom.properties"}) {
      Properties properties = new Properties();
      try (InputStream in = AasLoader.class.getResourceAsStream(resource)) {
        if (in != null) {
          properties.load(in);
        }
      } catch (IOException e) {
        // try the next one
      }
      String version = properties.getProperty("version");
      if (version != null && !version.isBlank()) {
        return version;
      }
    }
    // Set by the Dockerfile, in case the jar's resources cannot be read.
    String fromEnvironment = System.getenv("AAS2CD_VERSION");
    return fromEnvironment == null || fromEnvironment.isBlank() ? "unknown" : fromEnvironment;
  }
}
