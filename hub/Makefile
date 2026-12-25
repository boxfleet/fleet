BUILD_FLAGS := -trimpath -ldflags "-s -w"

.PHONY: build ui test base.dw

build: ui
	CGO_ENABLED=0 go build -tags ui $(BUILD_FLAGS) -o bin/hub .

ui: ../node_modules
	cd .. && npx tsc -b && npx vite build --outDir hub/ui/dist --emptyOutDir

../node_modules:
	cd .. && npm ci

test:
	test -z "$$(gofmt -l .)"
	go vet ./...
	go test ./...

base.dw:
	cp ../policy/base.dw base.dw
