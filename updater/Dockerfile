# Built on k5aux (arm64) via `build: ./updater` -- never built on the Mac and
# pushed, or the image won't start on the Pi.

FROM rocker/r-ver:4.5

# rocker's own setup script writes the LEGACY PPM URL (__linux__/<codename>/)
# into Rprofile.site, and that form silently falls back to SOURCE on arm64 --
# which means compiling from scratch on a Raspberry Pi. The explicit
# noble-aarch64 path serves real prebuilt binaries. Do not "simplify" this.
RUN ARCH="$(dpkg --print-architecture)" \
 && if [ "$ARCH" = "arm64" ]; then \
      REPO="https://packagemanager.posit.co/cran/latest/bin/linux/noble-aarch64/4.5"; \
    else \
      REPO="https://packagemanager.posit.co/cran/__linux__/noble/latest"; \
    fi \
 && echo "options(repos = c(CRAN = '${REPO}'), HTTPUserAgent = sprintf('R/%s R (%s)', getRversion(), paste(getRversion(), R.version\$platform, R.version\$arch, R.version\$os)))" \
      > /usr/local/lib/R/etc/Rprofile.site

RUN apt-get update \
 && apt-get install -y --no-install-recommends libcurl4-openssl-dev libssl-dev \
 && rm -rf /var/lib/apt/lists/*

# fflr is pure R (httr, jsonlite, tibble) and not on CRAN. Pinned to a commit
# rather than a tag: the repo's tags stop at v2.3.0.9000 (2024) and the CalVer
# releases since were never tagged, so `@2026.0.1` resolves to nothing. Pinning
# matters -- an unpinned master would let a rebuild pick up a breaking change
# mid-season.
ARG FFLR_REF=df2cbd19a86cb16e9f6f56df79459dabc9c1bea4
RUN install2.r --error --skipinstalled httr jsonlite tibble remotes \
 && FFLR_REF="$FFLR_REF" R -e "remotes::install_github(paste0('k5cents/fflr@', Sys.getenv('FFLR_REF')), upgrade = 'never')" \
 && rm -rf /tmp/downloaded_packages

WORKDIR /app
COPY teams.json update.R cadence.R writers.R join.R lineups.R positions.R ./

ENV OUT_DIR=/srv/data \
    FFL_LEAGUE_ID=252353 \
    TZ=America/New_York

# No HEALTHCHECK: the meaningful signal is the freshness of status.json, which
# Uptime Kuma keyword-checks through the whole chain from outside.
CMD ["Rscript", "/app/update.R"]
