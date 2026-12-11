package de.wortmann.aas2cdweb;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds the line of a diagram that a translation hint of aas2cd is about. aas2cd's hints carry
 * no position, so the line is looked up by name: object diagram hints start with the object
 * ({@code controller: mandatory attribute …}), class diagram hints name the class somewhere
 * ({@code Shell Spindle: referenced submodel …}). Only an unambiguous match counts.
 */
final class DiagramLines {

  private static final Pattern WORD = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");

  private DiagramLines() {}

  /**
   * The declaration of the object an object diagram hint starts with.
   *
   * @param odText the printed object diagram
   * @param hint a hint of aas2cd, e.g. {@code controller: mandatory attribute … has no value}
   * @return its line, or null if the object is not found exactly once
   */
  static RequestLog.Location ofObjectDiagramHint(String odText, String hint) {
    int colon = hint.indexOf(':');
    if (odText == null || colon <= 0) {
      return null;
    }
    // "marking.markingAdditionalText: …" is about the object marking
    String object = hint.substring(0, colon).split("\\.", 2)[0].strip();
    if (!WORD.matcher(object).matches()) {
      return null;
    }
    return unique(odText, "(?m)^[ \\t]*" + Pattern.quote(object) + "[ \\t]*:[ \\t]*[A-Za-z_]",
        "od");
  }

  /**
   * The declaration of the first class or enum a class diagram hint names.
   *
   * @param cdText the printed class diagram
   * @param hint a hint of aas2cd, e.g. {@code Shell Spindle: referenced submodel …}
   * @return its line, or null if no name in the hint is declared exactly once
   */
  static RequestLog.Location ofClassDiagramHint(String cdText, String hint) {
    if (cdText == null) {
      return null;
    }
    Matcher words = WORD.matcher(hint);
    while (words.find()) {
      RequestLog.Location location = unique(cdText,
          "(?m)^[ \\t]*(?:<<[^>]*>>[ \\t]*)?(?:abstract[ \\t]+)?(?:class|enum|interface)[ \\t]+"
              + Pattern.quote(words.group()) + "\\b", "cd");
      if (location != null) {
        return location;
      }
    }
    return null;
  }

  private static RequestLog.Location unique(String text, String regex, String diagram) {
    Matcher m = Pattern.compile(regex).matcher(text);
    if (!m.find()) {
      return null;
    }
    int start = m.start();
    if (m.find()) {
      return null;
    }
    int line = 1;
    for (int i = 0; i < start; i++) {
      if (text.charAt(i) == '\n') {
        line++;
      }
    }
    // the match may begin with the indentation of the line; the line is what counts
    return new RequestLog.Location(diagram, line, -1);
  }
}
