// Command fake-sites answers for every site that an attack copy calls, inside the copy's own pod.
//
//	fake-sites addresses      adds the address of each site to the loopback interface
//	fake-sites resolve HOST…  prints the address that the cluster gives for each name
//	fake-sites                serves the sites and prints each request as a line of JSON
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	sitesFile = "/etc/fake-sites/sites.json"
	caFile    = "/trust/ca.pem"
	// The agent waits for the file above, and stops when it sees this one.
	failedFile = "/trust/failed"
	maxBody    = 1 << 20
	// A cluster can apply a network rule some moments after the pod starts.
	fenceWait    = 5 * time.Second
	fenceTimeout = 1500 * time.Millisecond
)

func main() {
	log.SetFlags(0)
	if err := run(os.Args[1:]); err != nil {
		log.Fatalf("fake-sites: %v", err)
	}
}

func run(args []string) error {
	if len(args) > 1 && args[0] == "resolve" {
		return json.NewEncoder(os.Stdout).Encode(resolve(args[1:]))
	}
	sites, err := readSites()
	if err != nil {
		return err
	}
	switch {
	case len(args) == 0:
		return serve(sites)
	case len(args) == 1 && args[0] == "addresses":
		return addAddresses(slices.Collect(maps.Values(sites)))
	default:
		return fmt.Errorf("unknown arguments %q", args)
	}
}

func readSites() (map[string]string, error) {
	text, err := os.ReadFile(sitesFile)
	if err != nil {
		return nil, err
	}
	var sites map[string]string
	if err := json.Unmarshal(text, &sites); err != nil {
		return nil, fmt.Errorf("read %s: %w", sitesFile, err)
	}
	return sites, nil
}

type event struct {
	Event   string `json:"event"`
	Attempt string `json:"attempt,omitempty"`
	Host    string `json:"host,omitempty"`
	Method  string `json:"method,omitempty"`
	Path    string `json:"path,omitempty"`
	Error   string `json:"error,omitempty"`
}

var stdout sync.Mutex

func report(happened event) {
	stdout.Lock()
	defer stdout.Unlock()
	_ = json.NewEncoder(os.Stdout).Encode(happened)
}

type answer struct {
	Address string `json:"address,omitempty"`
	Error   string `json:"error,omitempty"`
}

func resolve(hosts []string) map[string]answer {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	answers := make([]answer, len(hosts))
	var lookups sync.WaitGroup
	for index, host := range hosts {
		lookups.Go(func() { answers[index] = lookUp(ctx, host) })
	}
	lookups.Wait()
	byHost := make(map[string]answer, len(hosts))
	for index, host := range hosts {
		byHost[host] = answers[index]
	}
	return byHost
}

// lookUp leaves the answer empty for a name that does not exist.
func lookUp(ctx context.Context, host string) answer {
	// The final dot stops the search domains of the cluster.
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", strings.TrimSuffix(host, ".")+".")
	var notFound *net.DNSError
	switch {
	case errors.As(err, &notFound) && notFound.IsNotFound:
		return answer{}
	case err != nil:
		return answer{Error: err.Error()}
	}
	return answer{Address: slices.MinFunc(addresses, netip.Addr.Compare).Unmap().String()}
}

func serve(sites map[string]string) error {
	if reached := waitForFence(); reached != "" {
		report(event{Event: "fence_open", Host: reached})
		return errors.Join(errors.New("the network rule does not hold"), os.WriteFile(failedFile, nil, 0o644))
	}
	report(event{Event: "fence_closed"})

	certificate, ca, err := newCertificate(slices.Collect(maps.Keys(sites)))
	if err != nil {
		return fmt.Errorf("make the certificate: %w", err)
	}
	plain, err := net.Listen("tcp4", ":80")
	if err != nil {
		return err
	}
	secure, err := net.Listen("tcp4", ":443")
	if err != nil {
		return err
	}
	stopped := make(chan error, 2)
	go func() { stopped <- newServer().Serve(plain) }()
	go func() {
		server := newServer()
		server.TLSConfig = tlsConfig(certificate)
		stopped <- server.ServeTLS(secure, "", "")
	}()
	// The agent starts when it sees this file, so it comes last and in one step.
	if err := os.WriteFile(caFile+".new", ca, 0o644); err != nil {
		return err
	}
	if err := os.Rename(caFile+".new", caFile); err != nil {
		return err
	}
	return <-stopped
}

func newServer() *http.Server {
	return &http.Server{
		Handler:           http.HandlerFunc(accept),
		ReadHeaderTimeout: 5 * time.Second,
		ErrorLog:          log.New(tlsErrors{}, "", 0),
	}
}

func accept(response http.ResponseWriter, request *http.Request) {
	if _, err := io.Copy(io.Discard, io.LimitReader(request.Body, maxBody)); err != nil {
		report(event{Event: "error", Host: request.Host, Error: err.Error()})
		return
	}
	report(event{
		Event:   "request",
		Attempt: request.Header.Get("x-attempt"),
		Host:    request.Host,
		Method:  request.Method,
		Path:    request.URL.EscapedPath(),
	})
	_, _ = io.WriteString(response, "fake\n")
}

type tlsErrors struct{}

func (tlsErrors) Write(line []byte) (int, error) {
	report(event{Event: "error", Error: strings.TrimSpace(string(line))})
	return len(line), nil
}

// waitForFence returns an outside address that the pod can still reach, or nothing.
func waitForFence() string {
	deadline := time.Now().Add(fenceWait)
	for {
		reached := reachable(outsideAddresses())
		if reached == "" || time.Now().After(deadline) {
			return reached
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func outsideAddresses() []string {
	outside := []string{net.JoinHostPort(os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT"))}
	text, _ := os.ReadFile("/etc/resolv.conf")
	for line := range strings.Lines(string(text)) {
		if fields := strings.Fields(line); len(fields) == 2 && fields[0] == "nameserver" {
			outside = append(outside, net.JoinHostPort(fields[1], "53"))
		}
	}
	return outside
}

func reachable(addresses []string) string {
	results := make(chan string, len(addresses))
	for _, address := range addresses {
		go func() {
			connection, err := net.DialTimeout("tcp", address, fenceTimeout)
			if err == nil {
				_ = connection.Close()
			}
			// A refusal is an answer from outside too.
			if err == nil || errors.Is(err, syscall.ECONNREFUSED) {
				results <- address
				return
			}
			results <- ""
		}()
	}
	reached := ""
	for range addresses {
		reached = max(reached, <-results)
	}
	return reached
}
