# Developer tasks for jarela-pet.
#
# Requires GNU Make plus Node.js/npm on PATH. Make is not bundled with
# Windows; install it with winget, chocolatey, scoop, or run inside Git Bash
# after installing it there.

NPM ?= npm
NODE ?= node

.DEFAULT_GOAL := help

.PHONY: help install dev build start typecheck check mcp smoke smoke-reconnect clean distclean rebuild

help:
	@$(NODE) -e "console.log(['jarela-pet make targets:', '', '  install     Install npm dependencies', '  dev         Run the app with hot reload', '  build       Build main, preload, and renderer into out/', '  start       Preview the built app', '  typecheck   Type-check TypeScript sources', '  check       Alias for typecheck', '  mcp         Run the stdio MCP bridge in the foreground', '  smoke       Smoke-test the MCP bridge (app must be running)', '  smoke-reconnect  Regression-test MCP reconnect (no app required)', '  clean       Remove build output (out/, dist/, release/)', '  distclean   Remove build output and node_modules', '  rebuild     Clean, then build', '', 'Run make with no target to print this list.'].join('\n'))"

install:
	$(NPM) install

dev:
	$(NPM) run dev

build:
	$(NPM) run build

start:
	$(NPM) run start

typecheck:
	$(NPM) run typecheck

check: typecheck

mcp:
	$(NPM) run mcp

smoke:
	@echo Note: the pet app must already be running.
	$(NPM) run smoke:mcp

smoke-reconnect:
	$(NPM) run smoke:reconnect

clean:
	@$(NODE) -e "const fs = require('node:fs'); for (const dir of ['out', 'dist', 'release']) fs.rmSync(dir, { recursive: true, force: true });"

distclean: clean
	@$(NODE) -e "require('node:fs').rmSync('node_modules', { recursive: true, force: true });"

rebuild: clean build
