FROM --platform=$BUILDPLATFORM node:24-alpine AS ui
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig*.json ./
COPY public public
COPY src src
# Behind the Box gateway the app is served under /fleet/.
ARG UI_BASE=/
RUN npx vite build --base=$UI_BASE

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS hub
WORKDIR /src
COPY hub/go.mod hub/go.sum ./
RUN go mod download
COPY hub .
COPY --from=ui /src/dist ui/dist
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -tags ui -trimpath -ldflags "-s -w" -o /hub .
RUN mkdir /data

# The simulator replays recorded calls with the policy engine of Box. "Test a policy" starts it.
FROM --platform=$BUILDPLATFORM rust:1.98.1-slim AS simulator
WORKDIR /src
ARG BUILDARCH TARGETARCH
# Fewer jobs need less memory.
ARG CARGO_BUILD_JOBS=default
RUN case "$TARGETARCH" in amd64) cpu=x86_64 ;; arm64) cpu=aarch64 ;; *) echo "No build for $TARGETARCH" >&2; exit 1 ;; esac && \
    echo "$cpu" > /cpu && rustup target add "$cpu-unknown-linux-gnu" && \
    if [ "$BUILDARCH" != "$TARGETARCH" ]; then \
      apt-get update && apt-get install -y --no-install-recommends \
        "gcc-$(echo "$cpu" | tr _ -)-linux-gnu" "libc6-dev-$TARGETARCH-cross"; \
    fi
COPY simulator/Cargo.toml simulator/Cargo.lock ./
COPY simulator/src src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    cpu=$(cat /cpu) && target="$cpu-unknown-linux-gnu" && \
    RUSTFLAGS="-C target-feature=+crt-static -C linker=$cpu-linux-gnu-gcc" \
      cargo build --release --locked --target "$target" && \
    cp "target/$target/release/box-policy-simulate" /box-policy-simulate

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=hub /hub /hub
COPY --from=simulator /box-policy-simulate /box-policy-simulate
COPY --from=hub --chown=nonroot:nonroot /data /data
# A container's loopback is out of reach from outside it.
ENV HUB_TELEMETRY_ADDR=0.0.0.0:4318 HUB_CONTROL_ADDR=0.0.0.0:4319 HUB_DATA=/data \
    HUB_SIMULATOR=/box-policy-simulate
VOLUME /data
EXPOSE 4318 4319
ENTRYPOINT ["/hub"]
