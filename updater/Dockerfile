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
#
# 87e32b8 is fflr 2026.0.2 plus evaluate_trade()'s `seasonId` and its
# replacement-level baseline, both of which trade.R passes.
# httpuv is trade.R's server; the updater never loads it.
ARG FFLR_REF=87e32b81875a9f8c988f583f8d00aa110e05024b
RUN install2.r --error --skipinstalled httr jsonlite tibble remotes httpuv \
 && FFLR_REF="$FFLR_REF" R -e "remotes::install_github(paste0('k5cents/fflr@', Sys.getenv('FFLR_REF')), upgrade = 'never')" \
 && rm -rf /tmp/downloaded_packages

WORKDIR /app
COPY teams.json update.R cadence.R writers.R join.R lineups.R positions.R players.R ahead.R trade.R ./

ENV OUT_DIR=/srv/data \
    FFL_LEAGUE_ID=252353 \
    TZ=America/New_York

# One image, two containers: gaa-data runs this CMD, gaa-trade overrides it
# with trade.R (see compose.yml).
# No HEALTHCHECK: the meaningful signal is the freshness of status.json, which
# Uptime Kuma keyword-checks through the whole chain from outside.
CMD ["Rscript", "/app/update.R"]
