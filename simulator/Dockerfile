FROM rust:1.98.1-slim AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src src
# Build scripts and macros cannot be static, and a named target keeps the flag away from them.
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    host=$(rustc -vV | sed -n 's/^host: //p') && \
    RUSTFLAGS="-C target-feature=+crt-static" cargo build --release --locked --target "$host" && \
    cp "target/$host/release/box-policy-simulate" /box-policy-simulate

FROM scratch
COPY --from=build /box-policy-simulate /box-policy-simulate
USER 65532:65532
ENTRYPOINT ["/box-policy-simulate"]
