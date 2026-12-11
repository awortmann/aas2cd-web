package de.wortmann.aas2cdweb;

import com.fasterxml.jackson.databind.JsonNode;
import de.se_rwth.commons.logging.Finding;
import de.wortmann.aas2cd.AasLoader;
import de.wortmann.aas2cd.AasToCdTranslator;
import de.wortmann.aas2cd.AasToCdTranslator.NamedEnvironment;
import de.wortmann.aas2cd.CdPrinter;
import de.wortmann.aas2cd.CdValidator;
import de.wortmann.aas2cd.OdPrinter;
import de.wortmann.aas2cd.OdValidator;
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
   * @param validate whether to validate the diagrams with MontiCore
   */
  record Request(String fileName, byte[] content, String diagramName, String packageName,
      AasToCdTranslator.Options options, boolean validate) {}

  /**
   * The result of a translation.
   *
   * @param ok whether the AAS could be translated at all
   * @param diagramName name of the generated diagram
   * @param cd the class diagram (CD4Code), null if not ok
   * @param cdValid whether the class diagram is valid; null if not validated
   * @param od the object diagram (OD4Development), null without instance values
   * @param odValid whether the object diagram is valid; null if none or not validated
   * @param log the log of this request
   */
  record Result(boolean ok, String diagramName, String cd, Boolean cdValid, String od,
      Boolean odValid, List<RequestLog.Entry> log) {}

  static final String VERSION = readVersion();

  Result translate(Request request) {
    RequestLog log = new RequestLog();
    log.debug("aas2cd " + VERSION + ", Java " + Runtime.version());
    log.debug("Eingabe " + request.fileName() + ": " + request.content().length + " Bytes, Format "
        + guessFormat(request.fileName(), request.content()));
    log.debug("Optionen: " + request.options() + ", Validierung "
        + (request.validate() ? "an" : "aus"));

    JsonNode environment;
    try {
      environment = AasLoader.load(request.fileName(), request.content());
    } catch (IOException e) {
      // Jackson hides the source but still says so; keep only line and column
      String message = String.valueOf(e.getMessage())
          .replaceAll("Source: REDACTED \\(`[^`]*` disabled\\); ", "");
      log.error("Die Eingabe ist keine lesbare Verwaltungsschale: " + message);
      return new Result(false, null, null, null, null, null, log.entries());
    } catch (RuntimeException e) {
      log.error("Fehler beim Einlesen: " + e);
      return new Result(false, null, null, null, null, null, log.entries());
    }
    if (!environment.isObject()) {
      log.error("Die Eingabe ist kein AAS-Environment (erwartet ein JSON-Objekt mit "
          + "assetAdministrationShells, submodels oder conceptDescriptions).");
      return new Result(false, null, null, null, null, null, log.entries());
    }
    log.info("Eingelesen: " + count(environment, "assetAdministrationShells")
        + " Verwaltungsschale(n), " + count(environment, "submodels") + " Submodell(e), "
        + count(environment, "conceptDescriptions") + " Concept Description(s)");

    String name = diagramName(request.diagramName(), request.fileName(), environment);
    String pkg = blankToNull(request.packageName());
    log.debug("Diagrammname " + name + (pkg == null ? "" : ", Paket " + pkg));

    AasToCdTranslator.Translation translation;
    try {
      translation = new AasToCdTranslator(request.options())
          .translateAll(name, pkg, List.of(new NamedEnvironment(request.fileName(), environment)));
    } catch (RuntimeException e) {
      log.error("Die Übersetzung ist fehlgeschlagen: " + e);
      return new Result(false, name, null, null, null, null, log.entries());
    }
    CdModel cd = translation.classDiagram();
    String cdText = CdPrinter.print(cd);
    log.info("Klassendiagramm erzeugt: " + cd.classes().size() + " Klassen, " + cd.enums().size()
        + " Enums, " + cd.associations().size() + " Assoziationen");
    cd.warnings.forEach(w -> log.warn("Hinweis: " + w));

    Optional<OdModel> od = translation.objectDiagram();
    String odText = null;
    if (od.isPresent()) {
      odText = OdPrinter.print(od.get(), cd.sources);
      log.info("Objektdiagramm erzeugt: " + od.get().objects.size() + " Objekte, "
          + od.get().links.size() + " Links");
      od.get().warnings.forEach(w -> log.warn("Hinweis zum Objektdiagramm: " + w));
    } else {
      log.info("Die AAS enthält keine Instanzwerte, daher kein Objektdiagramm.");
    }

    if (!request.validate()) {
      log.debug("Fertig nach " + log.elapsed() + " ms (ohne Validierung)");
      return new Result(true, name, cdText, null, odText, null, log.entries());
    }
    return validate(log, name, cd, cdText, od, odText);
  }

  /** Validates both diagrams with MontiCore; the object diagram needs the CD's symbol file. */
  private Result validate(RequestLog log, String name, CdModel cd, String cdText,
      Optional<OdModel> od, String odText) {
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
      report(log, "Klassendiagramm", cdResult.findings());
      boolean cdValid = cdResult.isValid();
      log.add(cdValid ? RequestLog.Level.INFO : RequestLog.Level.ERROR, cdValid
          ? "Klassendiagramm ist gültiges CD4Code (MontiCore-Parser und CoCos)."
          : "Das erzeugte Klassendiagramm ist kein gültiges CD4Code.");
      log.debug("CD-Validierung: " + (log.elapsed() - t) + " ms");

      Boolean odValid = null;
      if (od.isPresent()) {
        t = log.elapsed();
        OdValidator.Result odResult = OdValidator.validate(odText, folder);
        report(log, "Objektdiagramm", odResult.findings());
        odValid = odResult.isValid();
        log.add(odValid ? RequestLog.Level.INFO : RequestLog.Level.ERROR, odValid
            ? "Objektdiagramm ist gültiges OD4Development."
            : "Das erzeugte Objektdiagramm ist kein gültiges OD4Development.");
        log.debug("OD-Validierung: " + (log.elapsed() - t) + " ms");
      }
      log.debug("Fertig nach " + log.elapsed() + " ms");
      return new Result(true, name, cdText, cdValid, odText, odValid, log.entries());
    } catch (IOException | RuntimeException e) {
      log.error("Die Validierung ist fehlgeschlagen: " + e);
      return new Result(true, name, cdText, null, odText, null, log.entries());
    } finally {
      deleteQuietly(folder);
    }
  }

  private static void report(RequestLog log, String what, List<Finding> findings) {
    for (Finding f : findings) {
      log.add(f.isError() ? RequestLog.Level.ERROR : RequestLog.Level.WARN, what + ": " + f);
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
