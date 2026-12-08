# GAA — fantasy.k5cents.com
#
# A push to master deploys the site: CI builds it and publishes the `site`
# branch, and gaa-pull on k5aux checks that out within a couple of minutes.
# `make site` still rsyncs a local build straight to k5aux, as a fallback.
# Anything under updater/ or deploy/ still needs `make config` from here.

HOST     := k5aux
SSH_PORT := 55
REMOTE   := ~/services/gaa
SSH      := ssh -p $(SSH_PORT)
PORT     := 8899

.PHONY: help check history lineups positions model kickoffs fantasycast snapshot render serve trade deploy site config logs status clean

help: ## Show this help
	@grep -E '^[a-z-]+:.*?## .*$$' $(MAKEFILE_LIST) \
	  | awk 'BEGIN{FS=":.*?## "}{printf "  \033[1m%-9s\033[0m %s\n", $$1, $$2}'

history: ## Re-bake static/archive/*.json from the k5 package (Mac only)
	Rscript R/bake-history.R

lineups: ## Re-bake static/archive/lineups.json from raw/espn/ (no network)
	Rscript R/bake-lineups.R

positions: ## Re-bake static/archive/positions.json from raw/espn/ (no network)
	Rscript R/bake-positions.R

model: ## Re-bake static/archive/projection-error.json from raw/espn/ (no network)
	Rscript R/bake-projection-error.R

kickoffs: ## Add NFL kickoff times for new weeks in raw/espn/ to raw/nfl/ (network, no cookie)
	Rscript R/snapshot-kickoffs.R

fantasycast: ## Score ESPN's win% and ours -> static/archive/fantasycast.json (pulls the Pi's log; needs node)
	rsync -rt -e '$(SSH)' $(HOST):$(REMOTE)/data/log/ _log/
	Rscript R/fantasycast.R _log

snapshot: ## Save raw ESPN payloads for past seasons (needs ESPN_S2 in the env)
	@test -n "$$ESPN_S2" || { echo "set ESPN_S2 to the espn_s2 cookie value"; exit 1; }
	Rscript R/snapshot-espn.R

render: ## Build _site/
	@Rscript R/build-site.R

check: render ## What CI runs: parse every R file, build, link modules, check links and JSON (needs node)
	@Rscript -e 'f <- list.files(c("R", "updater"), "[.]R$$", full.names = TRUE); invisible(lapply(f, parse)); cat("ok:", length(f), "R files parse\n")'
	@node --check R/fantasycast-sim.cjs
	@node --experimental-vm-modules --no-warnings ci/check-site.mjs

serve: render ## Build and serve locally
	@echo "→ http://localhost:$(PORT)"
	@python3 -m http.server $(PORT) --directory _site

trade: render ## Build and serve locally WITH the trade API (needs fflr)
	@echo "→ http://localhost:8898/trade/"
	@SITE_DIR=_site PORT=8898 Rscript updater/trade.R

site: render ## Fallback: rsync a local build to k5aux (a master push deploys by itself)
	@$(SSH) $(HOST) 'mkdir -p $(REMOTE)/site $(REMOTE)/data'
	rsync -rt --delete --exclude 'data/' -e '$(SSH)' _site/ $(HOST):$(REMOTE)/site/
	@echo "→ https://fantasy.k5cents.com"

config: ## Push compose/Caddy config + updater and rebuild the stack
	@# pull/ must exist before compose starts gaa-pull, or Docker creates the
	@# bind-mount source as root and the container (uid 1000) can't write it.
	@$(SSH) $(HOST) 'mkdir -p $(REMOTE)/site $(REMOTE)/data $(REMOTE)/pull'
	rsync -rt -e '$(SSH)' deploy/ $(HOST):$(REMOTE)/
	rsync -rt --exclude '__pycache__' -e '$(SSH)' updater/ $(HOST):$(REMOTE)/updater/
	$(SSH) $(HOST) 'cd $(REMOTE) && docker compose up -d --build'
	@# gaa-web has no build key and the Caddyfile is bind-mounted, so `up -d`
	@# alone never notices a Caddyfile edit. `caddy reload` should do this
	@# gracefully but silently kept serving the old config in practice
	@# (2026-09-20) -- a plain restart is a few hundred ms of downtime on a
	@# personal site, and it actually works.
	$(SSH) $(HOST) 'cd $(REMOTE) && docker compose restart gaa-web'

deploy: config site ## Full deploy

logs: ## Tail the containers on k5aux
	$(SSH) $(HOST) 'cd $(REMOTE) && docker compose logs -f --tail 50'

status: ## What did the updater last write?
	@curl -fsS https://fantasy.k5cents.com/data/status.json | jq . \
	  || echo "no status.json yet (expected until Phase 1)"

refresh: ## Run one updater pass locally into ./data
	OUT_DIR=./data ONCE=1 TZ=America/New_York Rscript updater/update.R

clean: ## Remove the build output
	rm -rf _site
