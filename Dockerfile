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

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=hub /hub /hub
COPY --from=hub --chown=nonroot:nonroot /data /data
# A container's loopback is out of reach from outside it.
ENV HUB_TELEMETRY_ADDR=0.0.0.0:4318 HUB_CONTROL_ADDR=0.0.0.0:4319 HUB_DATA=/data
VOLUME /data
EXPOSE 4318 4319
ENTRYPOINT ["/hub"]
