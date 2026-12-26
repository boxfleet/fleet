FROM golang:1.27-alpine AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /fake-sites .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /fake-sites /fake-sites
ENTRYPOINT ["/fake-sites"]
