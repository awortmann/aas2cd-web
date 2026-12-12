# aas2cd-web: translation service for Google Cloud Run (also runs anywhere else Docker runs).
#
#   docker build -t aas2cd-web .
#   docker run -p 8080:8080 -e WEB_ROOT=/app/web aas2cd-web    # with the web page, for testing
#
# aas2cd is not built here: the build takes the executable jar of a GitHub release and checks
# its SHA-256 checksum. To update aas2cd, change both build arguments.
ARG AAS2CD_VERSION=0.4.0
ARG AAS2CD_SHA256=8ff5086a6dca8054ce2d684237c103b00455049fd0aa16764c235c60df14e776

FROM eclipse-temurin:21-jdk AS build
ARG AAS2CD_VERSION
ARG AAS2CD_SHA256
WORKDIR /build
ADD https://github.com/awortmann/aas2cd/releases/download/v${AAS2CD_VERSION}/aas2cd-${AAS2CD_VERSION}.jar \
    lib/aas2cd.jar
# ADD stores downloads with mode 600; the service runs as an unprivileged user and must read it.
RUN echo "${AAS2CD_SHA256}  lib/aas2cd.jar" | sha256sum -c - && chmod 644 lib/aas2cd.jar
COPY server/src src
RUN javac --release 21 -cp lib/aas2cd.jar -d classes $(find src -name '*.java') \
 && jar --create --file lib/aas2cd-web.jar -C classes .

FROM eclipse-temurin:21-jre
ARG AAS2CD_VERSION
ENV AAS2CD_VERSION=${AAS2CD_VERSION}
WORKDIR /app
COPY --from=build /build/lib/aas2cd.jar lib/aas2cd.jar
COPY --from=build /build/lib/aas2cd-web.jar lib/aas2cd-web.jar
COPY web web
# files copied from a local checkout keep their mode; the service user must read all of them
RUN chmod -R a+rX web
# Class-data sharing: one translation at build time records the classes it loads, so a cold
# start on Cloud Run does not parse and verify them again. CDS needs jars, not class folders.
RUN java -Djava.awt.headless=true -XX:ArchiveClassesAtExit=/app/app.jsa -cp lib/aas2cd-web.jar:lib/aas2cd.jar \
      de.wortmann.aas2cdweb.Server --warmup web/examples/milling-machine.json
RUN useradd --system --uid 10001 app
USER app
ENV PORT=8080
EXPOSE 8080
CMD ["java", "-Djava.awt.headless=true", "-XX:SharedArchiveFile=/app/app.jsa", "-XX:MaxRAMPercentage=75", \
     "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", \
     "-cp", "lib/aas2cd-web.jar:lib/aas2cd.jar", "de.wortmann.aas2cdweb.Server"]
