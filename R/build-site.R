#!/usr/bin/env Rscript
# Assemble _site/ from templates/shell.html + pages/*.html.
#
# Base R only -- no Quarto, no bundler, no node. A page fragment carries its
# metadata in a leading <!--meta ... --> block and is injected into the shell.
# Pages other than index become <name>/index.html so the URLs stay clean under
# a plain file server, with no rewrite rules on either Caddy.
#
#   Rscript R/build-site.R        (or `make render`)

root <- getwd()
if (!dir.exists(file.path(root, "pages"))) stop("run from the repo root")

out <- file.path(root, "_site")
unlink(out, recursive = TRUE)
dir.create(out, recursive = TRUE)

ver <- format(Sys.time(), "%Y%m%d%H%M")   # cache-buster for css/js
shell <- readLines(file.path(root, "templates", "shell.html"), warn = FALSE)
shell <- paste(shell, collapse = "\n")

`%||%` <- function(x, y) if (is.null(x)) y else x

parse_meta <- function(txt) {
  m <- regmatches(txt, regexpr("(?s)<!--meta.*?-->", txt, perl = TRUE))
  meta <- list(title = "GAA", desc = "", script = "")
  if (length(m)) {
    body <- sub("(?s)^<!--meta\\s*", "", m, perl = TRUE)
    body <- sub("-->$", "", body)
    for (line in strsplit(body, "\n")[[1]]) {
      kv <- regmatches(line, regexec("^\\s*([a-z]+)\\s*:\\s*(.*?)\\s*$", line))[[1]]
      if (length(kv) == 3) meta[[kv[2]]] <- kv[3]
    }
    txt <- sub("(?s)<!--meta.*?-->\\s*", "", txt, perl = TRUE)
  }
  list(meta = meta, body = txt)
}

# copy a whole directory into _site, preserving structure
copy_into <- function(from, to) {
  if (!dir.exists(from)) return(invisible())
  dir.create(to, recursive = TRUE, showWarnings = FALSE)
  invisible(file.copy(list.files(from, full.names = TRUE), to, recursive = TRUE, overwrite = TRUE))
}

copy_into(file.path(root, "static"), out)                 # fonts/, lib/, archive/, favicon
copy_into(file.path(root, "assets"), file.path(out, "assets"))

# Page scripts are loaded as /assets/p-*.js?v=<ver>, but they import the shared
# modules as "./app.js" and "./sim.js" -- unversioned URLs the browser keeps
# cached across deploys, so a new page could run against an old app.js and
# fail on a missing export. Stamp the same version onto every sibling import.
# (Only app.js until 2026-12-04, when the simulation moved out of p-live.js;
# the version has to be the SAME on every importer, or two pages' worth of
# app.js would each run their own masthead stamp.)
for (f in list.files(file.path(out, "assets"), pattern = "\\.js$", full.names = TRUE)) {
  js <- readLines(f, warn = FALSE)
  writeLines(gsub('from "\\./([a-z-]+)\\.js"', sprintf('from "./\\1.js?v=%s"', ver), js), f)
}

# On the Pi, /data is a separate bind mount that Caddy serves ahead of the site
# root, so this copy exists only so `make serve` can preview live pages. The
# deploy rsync excludes it.
copy_into(file.path(root, "data"), file.path(out, "data"))

pages <- list.files(file.path(root, "pages"), pattern = "\\.html$", full.names = TRUE)
if (!length(pages)) stop("no pages found")

# `each:` in a page's meta builds one copy per owner (or per pair of owners),
# so /manager/KIER/ and /rivalry/BILL-KIER/ are real files and neither Caddy
# needs a rewrite rule. Owners come from the crosswalk, which also covers the
# current season. Base R only, so the abbrevs are pulled with a regex.
owners <- local({
  txt <- paste(readLines(file.path(root, "static", "archive", "teams.json"), warn = FALSE), collapse = "")
  m <- regmatches(txt, gregexpr('"abbrev":"([A-Z]+)"', txt))[[1]]
  sort(unique(sub('"abbrev":"([A-Z]+)"', "\\1", m)))
})

# ── navigation ──────────────────────────────────────────────────────────────
# Sections in the masthead, each section's pages as tabs in a row beneath it.
# Until 2026-09-29 the masthead was one flat list of ten links, and gaa.css
# carried four breakpoints measured to the pixel to fit exactly ten: an
# eleventh page (Schedule) wrapped it at the 1180px page max, and on a phone
# the list already wrapped to three rows of sticky header -- 145px of an 812px
# screen. Four sections fit one row at every width, and a new page is a new
# tab, not a layout change.
#
# A page is listed here or it is reachable only by links. The first page is
# where the section's own link goes. `also` claims paths by prefix -- the
# per-owner and per-pair pages -- for the section without giving them a tab.
# Tab labels needn't match page names: /season/ and /history/ would otherwise
# sit in sections of the same name.
nav <- list(
  list(label = "Live", pages = c(Live = "/live/"), also = "/matchup/"),
  list(label = "Season",
       pages = c(Standings = "/standings/", Playoffs = "/playoffs/", Scores = "/season/",
                 Schedule = "/schedule/")),
  list(label = "Rosters",
       pages = c(Coaching = "/coaching/", Positions = "/positions/", Trade = "/trade/")),
  list(label = "History",
       pages = c(Seasons = "/history/", Records = "/records/", Managers = "/managers/"),
       also = c("/manager/", "/rivalry/"))
)

section_of <- function(path) {
  for (s in nav) {
    if (path %in% s$pages || any(startsWith(path, s$also %||% character()))) return(s)
  }
  NULL
}

# Marked at build time rather than by script, so it is right before app.js
# loads and on a page whose script fails. The section link is "true" (the
# current one of a set), the tab "page"; a manager page is in History without
# being any of its tabs, so it marks the section only.
link <- function(label, href, current) {
  sprintf('<a href="%s"%s>%s</a>', href,
          if (is.null(current)) "" else sprintf(' aria-current="%s"', current), label)
}

render_nav <- function(path) {
  here <- section_of(path)
  top <- vapply(nav, function(s) {
    cur <- if (!identical(s$label, here$label)) NULL
           else if (length(s$pages) == 1L) "page" else "true"
    link(s$label, s$pages[[1]], cur)
  }, "")
  sub <- if (!is.null(here) && length(here$pages) > 1L) {
    tabs <- vapply(seq_along(here$pages), function(i) {
      link(names(here$pages)[i], here$pages[[i]], if (here$pages[[i]] == path) "page" else NULL)
    }, "")
    sprintf('<nav class="subnav" aria-label="%s"><div class="subnav-inner">%s</div></nav>',
            here$label, paste(tabs, collapse = ""))
  } else ""
  list(top = paste(top, collapse = "\n      "), sub = sub)
}

# a listed page with no file behind it is a dead tab on every page of the site
local({
  have <- sub("\\.html$", "", list.files(file.path(root, "pages"), pattern = "\\.html$"))
  listed <- sub("^/(.*)/$", "\\1", unlist(lapply(nav, `[[`, "pages")))
  missing <- setdiff(listed, have)
  if (length(missing)) stop("nav lists pages that don't exist: ", paste(missing, collapse = ", "))
})

render_page <- function(parsed, dest) {
  # the URL path this file is served at: /standings/, /manager/KIER/, /
  path <- sub("index\\.html$", "", substring(dest, nchar(out) + 1L))
  navs <- render_nav(path)

  scripts <- if (nzchar(parsed$meta$script)) {
    sprintf('<script type="module" src="/assets/%s?v=%s"></script>',
            parsed$meta$script, ver)
  } else {
    sprintf('<script type="module" src="/assets/app.js?v=%s"></script>', ver)
  }

  html <- shell
  html <- gsub("{{TITLE}}", parsed$meta$title, html, fixed = TRUE)
  html <- gsub("{{DESC}}", parsed$meta$desc, html, fixed = TRUE)
  html <- gsub("{{VER}}", ver, html, fixed = TRUE)
  html <- gsub("{{SCRIPTS}}", scripts, html, fixed = TRUE)
  html <- gsub("{{NAV}}", navs$top, html, fixed = TRUE)
  html <- gsub("{{SUBNAV}}", navs$sub, html, fixed = TRUE)
  # BODY last: page content may legitimately contain other braces
  html <- sub("{{BODY}}", parsed$body, html, fixed = TRUE)

  dir.create(dirname(dest), recursive = TRUE, showWarnings = FALSE)
  writeLines(html, dest)
}

built <- 0L
for (p in pages) {
  name <- sub("\\.html$", "", basename(p))
  raw <- paste(readLines(p, warn = FALSE), collapse = "\n")
  parsed <- parse_meta(raw)

  # `each: owner` builds <name>/<ABBREV>/ with {{OWNER}} filled in; `each: pair`
  # builds <name>/<A>-<B>/ for every pair, alphabetical, with {{A}} and {{B}}.
  # The bare <name>/ redirects to `index:` (default /<name>s/).
  if (nzchar(parsed$meta$each %||% "")) {
    subs <- switch(parsed$meta$each,
      owner = lapply(owners, function(o) c(OWNER = o)),
      pair  = apply(combn(owners, 2), 2, function(x) c(A = x[1], B = x[2]), simplify = FALSE),
      stop("unknown each: ", parsed$meta$each)
    )
    for (v in subs) {
      fill <- function(x) { for (k in names(v)) x <- gsub(sprintf("{{%s}}", k), v[[k]], x, fixed = TRUE); x }
      one <- parsed
      one$meta <- lapply(parsed$meta, fill)
      one$body <- fill(parsed$body)
      render_page(one, file.path(out, name, paste(v, collapse = "-"), "index.html"))
    }
    target <- parsed$meta$index %||% sprintf("/%ss/", name)
    redirect <- sprintf('<!DOCTYPE html><meta charset="utf-8"><title>GAA</title><meta http-equiv="refresh" content="0; url=%s"><link rel="canonical" href="%s">', target, target)
    writeLines(redirect, file.path(out, name, "index.html"))
    built <- built + length(subs)
    cat(sprintf("  %-14s -> _site/%s/*/index.html (%d pages)\n", basename(p), name, length(subs)))
    next
  }

  dest <- if (name == "index") {
    file.path(out, "index.html")
  } else {
    dir.create(file.path(out, name), showWarnings = FALSE)
    file.path(out, name, "index.html")
  }
  render_page(parsed, dest)
  built <- built + 1L
  cat(sprintf("  %-14s -> %s\n", basename(p), sub(paste0(root, "/"), "", dest)))
}

n <- length(list.files(out, recursive = TRUE))
cat(sprintf("built %d pages, %d files total\n", built, n))
