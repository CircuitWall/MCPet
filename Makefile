# Developer tasks for mcpet.
#
# Requires GNU Make plus Node.js/npm on PATH. Make is not bundled with
# Windows; install it with winget, chocolatey, scoop, or run inside Git Bash
# after installing it there.

NPM ?= npm
NODE ?= node

.DEFAULT_GOAL := help

.PHONY: help install dev build start launch deploy typecheck check mcp test test-all test-unit test-integration doctor smoke smoke-reconnect clean distclean rebuild

help:
	@$(NODE) -e "console.log(['mcpet make targets:', '', '  install     Install npm dependencies', '  dev         Run the app with hot reload', '  build       Build main, preload, and renderer into out/', '  start       Preview the built app', '  launch      Build, then launch the app in the foreground', '  deploy      Typecheck, build, install to the user Programs folder with a Start Menu shortcut, and restart', '  test-unit   Run the unit tests (vitest)', '  test-integration  Build and run the Windows-only integration tests', '  test        Unit tests plus the reconnect check (any OS, no app needed)', '  test-all    test, then the Windows-only integration suite', '  doctor      Check the pet, control API, and MCP bridge; print the host config', '  typecheck   Type-check TypeScript sources', '  check       Alias for typecheck', '  mcp         Run the stdio MCP bridge in the foreground', '  smoke       Smoke-test the MCP bridge (app must be running)', '  smoke-reconnect  Regression-test MCP reconnect (no app required)', '  clean       Remove build output (out/, dist/, release/)', '  distclean   Remove build output and node_modules', '  rebuild     Clean, then build', '', 'Run make with no target to print this list.'].join('\n'))"

install:
	$(NPM) install

dev:
	$(NPM) run dev

build:
	$(NPM) run build

start:
	$(NPM) run start

launch: build
	$(NPM) run start

deploy:
	$(NPM) run deploy

typecheck:
	$(NPM) run typecheck

check: typecheck

test:
	$(NPM) test

test-all:
	$(NPM) run test:all

test-unit:
	$(NPM) run test:unit

test-integration:
	$(NPM) run test:integration

mcp:
	$(NPM) run mcp

doctor:
	$(NPM) run doctor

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
