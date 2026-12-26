# Retrieve the UUID from ``metadata.json``
UUID = $(shell grep -E '^[ ]*"uuid":' ./metadata.json | sed 's@^[ ]*"uuid":[ ]*"\(.\+\)",[ ]*@\1@')
VERSION_NAME = $(shell grep version-name metadata.json | awk -F\" '{print $$4}')

ifeq ($(XDG_DATA_HOME),)
XDG_DATA_HOME = $(HOME)/.local/share
endif

ifeq ($(strip $(DESTDIR)),)
INSTALLBASE = $(XDG_DATA_HOME)/gnome-shell/extensions
else
INSTALLBASE = $(DESTDIR)/usr/share/gnome-shell/extensions
endif
INSTALLNAME = $(UUID)

SOURCES = src/*.ts src/*/*.ts *.scss icons/*.svg schemas/*.gschema.xml po/* metadata.json README.md

.PHONY: help clean compile debug listen install local-install uninstall zip-file lint fmt fmt-check test e2e compare fuzz i18n-rescan
.DEFAULT_GOAL := zip-file

# We no longer call `glib-compile-schemas`. This flag now controls whether the .gschemas.xml file is included in _build.
COMPILE_SCHEMAS = true

define HELP
Run `make local-install` to get started or make another target...

make targets:
  compile          Compiles everything into _build.
  zip-file         Compiles and produces an installable zip.
  local-install    Compiles and installs with gnome-extensions.
  install          Basic install without compiling schemas:
                   you probably want `local-install` if you're not a packager.
  uninstall        Uninstalls the extension.
  clean            Deletes build artifacts.
  debug            Starts a nested GNOME session for testing your changes.
  test             Runs unit tests.
  e2e              Runs end-to-end tests (GNOME 50+).
                   Run specific tests with e.g.:
                       make e2e TESTS="tests/e2e/target/minimal.test.js"
                   Set CASE to only run tests with that in their name,
                   KNOWN_BUGS=1 to also run those that known bugs break,
                   RECORD=1 to record all tests and not only failing ones, and
                   JOBS to run several files at once. Logs and recordings
                   of failing tests are saved to tests/e2e/results/.
  compare          Runs e2e tests with an older build and the current one, and
                   records both side by side, to show what a change does, e.g.:
                       make compare BEFORE=old.zip CASE="part of a name"
                   Known bugs are included. TESTS and JOBS work here too.
  fuzz             Does random things until windows are hidden, drawn or tiled the
                   wrong way, and finds the fewest steps that lead to it.
                   Set JOBS to run several at once, DURATION to the seconds to
                   look for (300), and SEED or REPLAY to repeat what an earlier
                   run did.
  lint             Analyzes code with oxlint.
  fmt              Formats code with oxfmt.
  fmt-check        Checks code formatting with oxfmt.
  i18n-rescan      Scans the codebase for translatable strings.
  help             Prints this help message.
endef
export HELP
help:
	@echo "$$HELP"

clean:
	rm -rf _build schemas/gschemas.compiled target tests/e2e/target tests/e2e/results tsconfig.tsbuildinfo $(UUID)_*.zip

compile: _build/extension.js
_build/extension.js: node_modules/.package-lock.json $(SOURCES) scripts/transpile.sh
	COMPILE_SCHEMAS=$(COMPILE_SCHEMAS) ./scripts/transpile.sh

debug: local-install
	@if [ "$$(gnome-shell --version | awk '{print int($$3)}')" -ge 49 ]; then \
		dbus-run-session gnome-shell --devkit --wayland; \
	else \
		dbus-run-session gnome-shell --nested --wayland; \
	fi

node_modules/.package-lock.json: package.json package-lock.json
	npm ci

listen:
	journalctl -o cat -n 0 -f "$$(which gnome-shell)" | grep -v warning

local-install: zip-file
	gnome-extensions install -f $(UUID)_$(VERSION_NAME).zip
	bash scripts/configure.sh

install: compile
	rm -rf $(INSTALLBASE)/$(INSTALLNAME)
	mkdir -p $(INSTALLBASE)/$(INSTALLNAME)
	cp -r _build/* $(INSTALLBASE)/$(INSTALLNAME)/

uninstall:
	rm -rf $(INSTALLBASE)/$(INSTALLNAME)
	echo "To complete uninstallation, reset your keyboard shortcuts in GNOME Settings."

zip-file: $(UUID)_$(VERSION_NAME).zip
$(UUID)_$(VERSION_NAME).zip: compile
	cd _build && zip -qr "../$(UUID)_$(VERSION_NAME).zip" .

lint: node_modules/.package-lock.json
	npx oxlint

fmt: node_modules/.package-lock.json
	npx oxfmt

fmt-check: node_modules/.package-lock.json
	npx oxfmt --check

# Unit tests run under Node, so they can only cover code that doesn't load GNOME libraries
test: node_modules/.package-lock.json
# 	Type-check tests
	npx tsc -p tests --noEmit 
#   Run tests
	npx tsx --import ./tests/polyfill/loader.ts --test 'tests/*.test.ts'

e2e: zip-file
	npx tsc -p tests/e2e
	npx tsx scripts/e2e-tests.ts "$(UUID)_$(VERSION_NAME).zip" $(TESTS)

compare: zip-file
	@test -n "$(BEFORE)" || { echo "Set BEFORE to the zip of the older build."; exit 1; }
	npx tsc -p tests/e2e
	BEFORE="$(BEFORE)" npx tsx scripts/e2e-tests.ts "$(UUID)_$(VERSION_NAME).zip" $(TESTS)

fuzz: zip-file
	npx tsc -p tests/e2e
	npx tsx scripts/e2e-tests.ts "$(UUID)_$(VERSION_NAME).zip" tests/e2e/target/random_steps.hotplug.fuzz.js

i18n-rescan:
	xgettext --from-code=UTF-8 --output=po/shatter-shell@adilhanney.com.pot src/*.ts src/**/*.ts schemas/*.xml keybindings/*.xml
