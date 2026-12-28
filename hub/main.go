// Command hub receives telemetry from Strands Box sandboxes, publishes their policy and serves the
// Strands Fleet UI.
package main

import (
	"cmp"
	"context"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"strands-fleet/hub/internal/fleet"
	"strands-fleet/hub/internal/policy"
	"strands-fleet/hub/internal/server"
	"strands-fleet/hub/internal/status"
	"strands-fleet/hub/ui"
)

const (
	saveEvery         = time.Second
	readHeaderTimeout = 10 * time.Second
)

//go:embed base.dw
var defaultBase string

type config struct {
	telemetry  string
	control    string
	data       string
	basePolicy string
	readOnly   bool
	simulator  string
	boxPolicy  string
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("hub: ")
	config, err := parseConfig(os.Args[1:], os.Getenv)
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, config); err != nil {
		log.Fatal(err)
	}
}

func parseConfig(args []string, env func(string) string) (config, error) {
	readOnly, err := strconv.ParseBool(cmp.Or(env("HUB_READ_ONLY"), "false"))
	if err != nil {
		return config{}, fmt.Errorf("HUB_READ_ONLY: %w", err)
	}
	address := net.JoinHostPort(cmp.Or(env("HUB_HOST"), "127.0.0.1"), cmp.Or(env("HUB_PORT"), "4318"))

	var c config
	flags := flag.NewFlagSet("hub", flag.ContinueOnError)
	flags.StringVar(&c.telemetry, "telemetry", cmp.Or(env("HUB_TELEMETRY_ADDR"), address),
		"listen `address` for OTLP (HUB_TELEMETRY_ADDR)")
	flags.StringVar(&c.control, "control", cmp.Or(env("HUB_CONTROL_ADDR"), address),
		"listen `address` for the API and the UI (HUB_CONTROL_ADDR)")
	flags.StringVar(&c.data, "data", cmp.Or(env("HUB_DATA"), "data"),
		"`directory` for policy revisions and box status (HUB_DATA)")
	flags.StringVar(&c.basePolicy, "base-policy", env("HUB_BASE_POLICY"),
		"Dogwood `file` for the first revision, instead of the built-in one (HUB_BASE_POLICY)")
	flags.BoolVar(&c.readOnly, "read-only", readOnly,
		"refuse policy changes (HUB_READ_ONLY)")
	flags.StringVar(&c.simulator, "simulator", env("HUB_SIMULATOR"),
		"`program` that compares two policies on recorded decisions (HUB_SIMULATOR)")
	flags.StringVar(&c.boxPolicy, "box-policy", env("HUB_BOX_POLICY"),
		"`name` of the BoxPolicy that carries the policy to the Box Operator of this cluster (HUB_BOX_POLICY)")
	return c, flags.Parse(args)
}

func run(parent context.Context, c config) error {
	base := defaultBase
	if c.basePolicy != "" {
		content, err := os.ReadFile(c.basePolicy)
		if err != nil {
			return err
		}
		base = string(content)
	}
	store, err := policy.OpenFileStore(c.data, base)
	if err != nil {
		return err
	}
	var source policy.Source = store
	var guards *policy.GuardStore
	var reports func(context.Context) ([]policy.Report, error)
	if c.boxPolicy != "" {
		cluster, err := policy.InCluster(os.Getenv)
		if err != nil {
			return fmt.Errorf("-box-policy: %w", err)
		}
		if source, err = policy.PublishAsBoxPolicy(parent, store, cluster, c.boxPolicy); err != nil {
			return err
		}
		log.Printf("the Box Operator gets the policy as BoxPolicy %s", c.boxPolicy)
		if guards, err = policy.OpenGuards(parent, c.data, cluster, c.boxPolicy); err != nil {
			return err
		}
		reports = cluster.Reports
	}
	saved, err := status.Open(c.data)
	if err != nil {
		return err
	}
	files, err := ui.Files()
	if err != nil {
		return err
	}
	state := fleet.New(fleet.Now)
	state.Restore(saved.Load())
	hub := server.New(state, source, server.Options{ReadOnly: c.readOnly, UI: files, Simulator: c.simulator, Guards: guards, Reports: reports})

	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	servers, err := listen(c, hub, cancel)
	if err != nil {
		return err
	}
	log.Printf("policy %s", source.Current().FileName)
	if c.readOnly {
		log.Print("read-only, so the policy cannot change here")
	}
	go hub.Run(ctx)
	keepStatus(ctx, hub, saved)
	for _, s := range servers {
		_ = s.Close()
	}
	if parent.Err() != nil {
		return nil
	}
	return context.Cause(ctx)
}

func listen(c config, hub *server.Hub, fail context.CancelCauseFunc) ([]*http.Server, error) {
	type endpoint struct {
		address, serves string
		handler         http.Handler
	}
	endpoints := []endpoint{
		{c.telemetry, "OTLP", hub.Telemetry()},
		{c.control, "API", hub.Control()},
	}
	if c.telemetry == c.control {
		endpoints = []endpoint{{c.control, "OTLP and API", hub.All()}}
	}
	var servers []*http.Server
	for _, e := range endpoints {
		listener, err := net.Listen("tcp", e.address)
		if err != nil {
			for _, s := range servers {
				_ = s.Close()
			}
			return nil, err
		}
		s := &http.Server{Handler: e.handler, ReadHeaderTimeout: readHeaderTimeout}
		servers = append(servers, s)
		go func() {
			if err := s.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
				fail(err)
			}
		}()
		log.Printf("%s on http://%s", e.serves, listener.Addr())
		if address := listener.Addr().(*net.TCPAddr); e.address == c.control && !address.IP.IsLoopback() {
			log.Printf("warning: the API has no login, so anyone who reaches %s can use it", address)
		}
	}
	return servers, nil
}

func keepStatus(ctx context.Context, hub *server.Hub, saved *status.Store) {
	save := func() {
		if err := saved.Save(hub.Status()); err != nil {
			log.Printf("cannot save the box status: %v", err)
		}
	}
	ticker := time.NewTicker(saveEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			save()
			return
		case <-ticker.C:
			save()
		}
	}
}
