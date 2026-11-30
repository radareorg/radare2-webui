VERSION=0.1.1
DISTZIP=radare2-webui-p-$(VERSION).zip

build: node_modules
	npx gulp

node_modules:
	npm install

dist release: node_modules
	npx gulp release
	rm -f ../../dist/$(DISTZIP)
	cd ../../dist && zip -r $(DISTZIP) p

all: build

run:
	r2 -q -e http.ui=p -e "http.root=$(CURDIR)/../../dev" -c=H /bin/ls

watch:
	npx gulp watch

.PHONY: all build dist release run watch
