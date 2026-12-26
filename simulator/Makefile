.PHONY: image test parity

image:
	docker build -t box-policy-simulate .

test:
	docker run --rm -v "$(CURDIR)/..:/repo" -w /repo/simulator \
		-v box-policy-cargo:/cargo -e CARGO_HOME=/cargo \
		-v box-policy-target:/target -e CARGO_TARGET_DIR=/target \
		rust:1.98.1-slim cargo test --locked

parity:
	./parity/run.sh
