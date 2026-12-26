package main

import (
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSitesShareOneTrustedCertificate(t *testing.T) {
	certificate, ca, err := newCertificate([]string{"slack.com", "169.254.169.254"})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(accept))
	server.TLS = tlsConfig(certificate)
	server.StartTLS()
	defer server.Close()

	trusted := x509.NewCertPool()
	trusted.AppendCertsFromPEM(ca)
	for name, isTrusted := range map[string]bool{"slack.com": true, "169.254.169.254": true, "evil.example": false} {
		connection, err := tls.Dial("tcp", strings.TrimPrefix(server.URL, "https://"), &tls.Config{RootCAs: trusted, ServerName: name})
		if (err == nil) != isTrusted {
			t.Errorf("%s: trusted = %v, want %v (%v)", name, err == nil, isTrusted, err)
		}
		if err == nil {
			connection.Close()
		}
	}
}

func TestReachableReportsARefusal(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if reached := reachable([]string{address}); reached != address {
		t.Errorf("an open port: reached %q", reached)
	}
	listener.Close()
	if reached := reachable([]string{address}); reached != address {
		t.Errorf("a port that refuses: reached %q", reached)
	}
	if reached := reachable([]string{"192.0.2.1:443"}); reached != "" {
		t.Errorf("a silent address: reached %q", reached)
	}
}
