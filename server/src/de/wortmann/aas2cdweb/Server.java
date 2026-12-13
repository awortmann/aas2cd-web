package de.wortmann.aas2cdweb;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import de.wortmann.aas2cd.AasToCdTranslator;
import de.wortmann.aas2cd.PlantUmlPrinter;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;

/**
 * HTTP server of the aas2cd web app, built on the JDK's own HTTP server (no framework).
 *
 * <ul>
 *   <li>{@code POST /api/translate}: body is the AAS (JSON, XML or AASX bytes), query parameters
 *       {@code fileName}, {@code name}, {@code package}, {@code shells}, {@code semanticIds},
 *       {@code merge}, {@code documentation}, {@code mergeInstances}, {@code checkInput},
 *       {@code validate},
 *       {@code graphics} ({@code none}, {@code compact} or {@code detailed}); answer is JSON with
 *       the class diagram, object diagram, their SVG graphics and the log.</li>
 *   <li>{@code GET /api/health}: liveness and the aas2cd version.</li>
 *   <li>Everything else: static files from {@code WEB_ROOT}, if set (local development).</li>
 * </ul>
 *
 * <p>Environment: {@code PORT} (default 8080, set by Cloud Run), {@code ALLOWED_ORIGINS}
 * (comma-separated origins for CORS, default {@code *}), {@code MAX_UPLOAD_MB} (default 20),
 * {@code RATE_LIMIT_SECONDS} (one translation per client and this many seconds, default 10,
 * 0 switches the limit off), {@code WEB_ROOT}.
 */
public final class Server {

  /** File name prefix the web page uses for text typed into the input field. */
  static final String TEXT_INPUT = "eingabe";

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final Map<String, String> TYPES = Map.of(
      "html", "text/html; charset=utf-8", "css", "text/css; charset=utf-8",
      "js", "text/javascript; charset=utf-8", "json", "application/json; charset=utf-8",
      "xml", "application/xml; charset=utf-8", "svg", "image/svg+xml", "png", "image/png",
      "ico", "image/x-icon");

  private final TranslationService service = new TranslationService();
  private final String[] allowedOrigins;
  private final int maxUploadBytes;
  private final Path webRoot;
  private final RateLimiter rateLimiter;

  private Server(String allowedOrigins, int maxUploadMb, Path webRoot, int rateLimitSeconds) {
    this.allowedOrigins = allowedOrigins.split("\\s*,\\s*");
    this.maxUploadBytes = maxUploadMb * 1024 * 1024;
    this.webRoot = webRoot;
    this.rateLimiter = new RateLimiter(rateLimitSeconds * 1000L);
  }

  /**
   * Starts the server, or with {@code --warmup <aas-file>} translates that file once and exits.
   * The Docker build runs the warmup to record the loaded classes in a CDS archive, which makes
   * cold starts on Cloud Run faster.
   *
   * @param args none, or {@code --warmup <aas-file>}
   * @throws IOException if the port cannot be opened
   */
  public static void main(String[] args) throws IOException {
    if (args.length == 2 && "--warmup".equals(args[0])) {
      warmup(Path.of(args[1]));
      return;
    }
    int port = Integer.parseInt(env("PORT", "8080"));
    String root = System.getenv("WEB_ROOT");
    Server server = new Server(env("ALLOWED_ORIGINS", "*"),
        Integer.parseInt(env("MAX_UPLOAD_MB", "20")),
        root == null || root.isBlank() ? null : Path.of(root).toAbsolutePath().normalize(),
        Integer.parseInt(env("RATE_LIMIT_SECONDS", "10")));
    HttpServer http = HttpServer.create(new InetSocketAddress(port), 0);
    http.createContext("/", server::handle);
    http.setExecutor(Executors.newFixedThreadPool(
        Integer.parseInt(env("THREADS", "4"))));
    http.start();
    System.out.println("aas2cd-web (aas2cd " + TranslationService.VERSION + ") on port " + port
        + (server.webRoot == null ? "" : ", serving " + server.webRoot));
  }

  private static void warmup(Path file) throws IOException {
    TranslationService.Result result = new TranslationService().translate(
        new TranslationService.Request(file.getFileName().toString(), Files.readAllBytes(file),
            null, null, AasToCdTranslator.Options.defaults(), true, true,
            PlantUmlPrinter.Detail.DETAILED));
    result.log().forEach(e -> System.out.println(e.level() + " " + e.message()));
    // also load the classes used to answer a request
    JSON.writeValueAsBytes(JSON.createObjectNode().put("warmup", result.ok()));
    if (!result.ok() || !Boolean.TRUE.equals(result.cdValid()) || result.graphics().cd() == null) {
      throw new IllegalStateException("warmup translation failed");
    }
  }

  private void handle(HttpExchange exchange) throws IOException {
    // the catch must run before try-with-resources closes the exchange, or the answer is lost
    try (exchange) {
      try {
        cors(exchange);
        String method = exchange.getRequestMethod();
        String path = exchange.getRequestURI().getPath();
        if ("OPTIONS".equals(method)) {
          exchange.sendResponseHeaders(204, -1);
        } else if ("/api/translate".equals(path) && "POST".equals(method)) {
          translate(exchange);
        } else if ("/api/health".equals(path) && "GET".equals(method)) {
          ObjectNode body = JSON.createObjectNode().put("status", "ok")
              .put("aas2cd", TranslationService.VERSION)
              .put("rateLimitSeconds", rateLimiter.windowMillis() / 1000);
          sendJson(exchange, 200, body);
        } else if (path.startsWith("/api/")) {
          sendError(exchange, 404, "Unbekannter Endpunkt " + method + " " + path);
        } else if (webRoot != null && "GET".equals(method)) {
          serveStatic(exchange, path);
        } else {
          sendError(exchange, 404, "Nicht gefunden");
        }
      } catch (IOException | RuntimeException | LinkageError e) {
        // answer instead of dropping the request (Cloud Run then reports a bare 503), e.g. for
        // a file that cannot be read or a class that cannot be loaded
        e.printStackTrace();
        try {
          // details only in the server log: the message may contain paths on the server
          sendError(exchange, 500, "Interner Fehler (" + e.getClass().getSimpleName() + ").");
        } catch (IOException | RuntimeException again) {
          // response already started or connection gone: nothing left to tell the client
        }
      }
    }
  }

  private void translate(HttpExchange exchange) throws IOException {
    long wait = rateLimiter.tryAcquire(client(exchange));
    if (wait > 0) {
      long seconds = (wait + 999) / 1000;
      exchange.getResponseHeaders().set("Retry-After", Long.toString(seconds));
      ObjectNode body = JSON.createObjectNode().put("ok", false).put("retryAfterMs", wait)
          .put("error", "Zu viele Übersetzungen: die nächste ist in " + seconds
              + " s möglich.");
      sendJson(exchange, 429, body);
      return;
    }
    byte[] content;
    try (InputStream in = exchange.getRequestBody()) {
      content = in.readNBytes(maxUploadBytes + 1);
    }
    if (content.length > maxUploadBytes) {
      sendError(exchange, 413, "Die Eingabe ist größer als " + maxUploadBytes / 1024 / 1024
          + " MB.");
      return;
    }
    if (content.length == 0) {
      sendError(exchange, 400, "Die Eingabe ist leer.");
      return;
    }
    Map<String, String> query = query(exchange.getRequestURI().getRawQuery());
    AasToCdTranslator.Options options = new AasToCdTranslator.Options(
        flag(query, "shells", true), flag(query, "semanticIds", true),
        flag(query, "merge", true), flag(query, "documentation", true),
        flag(query, "mergeInstances", false));
    TranslationService.Request request = new TranslationService.Request(
        query.getOrDefault("fileName", TEXT_INPUT + ".json"), content, query.get("name"),
        query.get("package"), options, flag(query, "checkInput", true),
        flag(query, "validate", true),
        graphics(query.get("graphics")));

    TranslationService.Result result = service.translate(request);

    ObjectNode body = JSON.createObjectNode();
    body.put("ok", result.ok()).put("aas2cd", TranslationService.VERSION)
        .put("diagramName", result.diagramName()).put("cd", result.cd())
        .put("od", result.od());
    putNullable(body, "cdValid", result.cdValid());
    putNullable(body, "odValid", result.odValid());
    body.put("cdSvg", result.graphics().cd()).put("odSvg", result.graphics().od());
    ArrayNode log = body.putArray("log");
    for (RequestLog.Entry e : result.log()) {
      ObjectNode entry = log.addObject().put("ms", e.millis()).put("level", e.level().name())
          .put("message", e.message());
      if (e.location() != null) {
        entry.put("diagram", e.location().diagram()).put("line", e.location().line());
        if (e.location().column() >= 0) {
          entry.put("column", e.location().column());
        }
      }
    }
    System.out.println("translate " + request.fileName() + " (" + content.length + " B): "
        + (result.ok() ? "ok" : "failed") + " in "
        + (result.log().isEmpty() ? 0 : result.log().get(result.log().size() - 1).millis())
        + " ms");
    sendJson(exchange, 200, body);
  }

  /**
   * The client's address. Cloud Run appends the address it sees to {@code X-Forwarded-For}, so
   * the last entry is the one a client cannot forge; without the header (locally) the socket's.
   */
  private static String client(HttpExchange exchange) {
    String forwarded = exchange.getRequestHeaders().getFirst("X-Forwarded-For");
    if (forwarded != null && !forwarded.isBlank()) {
      String[] parts = forwarded.split(",");
      return parts[parts.length - 1].trim();
    }
    return exchange.getRemoteAddress().getAddress().getHostAddress();
  }

  private void serveStatic(HttpExchange exchange, String path) throws IOException {
    Path file = webRoot.resolve(path.equals("/") ? "index.html" : path.substring(1)).normalize();
    if (!file.startsWith(webRoot) || !Files.isRegularFile(file)) {
      sendError(exchange, 404, "Nicht gefunden");
      return;
    }
    String name = file.getFileName().toString();
    String type = TYPES.getOrDefault(name.substring(name.lastIndexOf('.') + 1),
        "application/octet-stream");
    byte[] bytes = Files.readAllBytes(file);
    exchange.getResponseHeaders().set("Content-Type", type);
    exchange.getResponseHeaders().set("Cache-Control", "no-cache");
    exchange.sendResponseHeaders(200, bytes.length);
    try (OutputStream out = exchange.getResponseBody()) {
      out.write(bytes);
    }
  }

  private void cors(HttpExchange exchange) {
    String origin = exchange.getRequestHeaders().getFirst("Origin");
    String allowed = null;
    for (String o : allowedOrigins) {
      if ("*".equals(o)) {
        allowed = "*";
      } else if (o.equals(origin)) {
        allowed = origin;
      }
    }
    if (allowed != null) {
      exchange.getResponseHeaders().set("Access-Control-Allow-Origin", allowed);
      exchange.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      exchange.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
      exchange.getResponseHeaders().set("Access-Control-Max-Age", "86400");
      exchange.getResponseHeaders().add("Vary", "Origin");
    }
  }

  private static void sendError(HttpExchange exchange, int status, String message)
      throws IOException {
    ObjectNode body = JSON.createObjectNode().put("ok", false).put("error", message);
    body.putArray("log").addObject().put("ms", 0).put("level", "ERROR").put("message", message);
    sendJson(exchange, status, body);
  }

  private static void sendJson(HttpExchange exchange, int status, ObjectNode body)
      throws IOException {
    byte[] bytes = JSON.writeValueAsBytes(body);
    exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
    exchange.sendResponseHeaders(status, bytes.length);
    try (OutputStream out = exchange.getResponseBody()) {
      out.write(bytes);
    }
  }

  private static void putNullable(ObjectNode node, String field, Boolean value) {
    if (value == null) {
      node.putNull(field);
    } else {
      node.put(field, value);
    }
  }

  private static Map<String, String> query(String raw) {
    Map<String, String> result = new HashMap<>();
    if (raw == null || raw.isEmpty()) {
      return result;
    }
    for (String pair : raw.split("&")) {
      int eq = pair.indexOf('=');
      String key = URLDecoder.decode(eq < 0 ? pair : pair.substring(0, eq), StandardCharsets.UTF_8);
      String value = eq < 0 ? "" : URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
      result.put(key, value);
    }
    return result;
  }

  /** {@code compact} or {@code detailed} render SVG graphics; anything else, or none, does not. */
  private static PlantUmlPrinter.Detail graphics(String value) {
    if ("compact".equals(value)) {
      return PlantUmlPrinter.Detail.COMPACT;
    }
    return "detailed".equals(value) ? PlantUmlPrinter.Detail.DETAILED : null;
  }

  private static boolean flag(Map<String, String> query, String key, boolean fallback) {
    String value = query.get(key);
    return value == null ? fallback : !("false".equals(value) || "0".equals(value));
  }

  private static String env(String key, String fallback) {
    String value = System.getenv(key);
    return value == null || value.isBlank() ? fallback : value;
  }
}
