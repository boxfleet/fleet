package main

import (
	"fmt"
	"net/netip"
	"slices"
	"syscall"
	"unsafe"
)

// interfaceRequest is `struct ifreq` with an IPv4 address in it.
type interfaceRequest struct {
	name    [syscall.IFNAMSIZ]byte
	address syscall.RawSockaddrInet4
	_       [8]byte
}

func addAddresses(texts []string) error {
	slices.Sort(texts)
	socket, err := syscall.Socket(syscall.AF_INET, syscall.SOCK_DGRAM, 0)
	if err != nil {
		return fmt.Errorf("open a socket: %w", err)
	}
	defer syscall.Close(socket)
	for index, text := range slices.Compact(texts) {
		address, err := netip.ParseAddr(text)
		if err != nil || !address.Is4() {
			return fmt.Errorf("%q is not an IPv4 address", text)
		}
		alias := fmt.Sprintf("lo:%d", index+1)
		if err := set(socket, syscall.SIOCSIFADDR, alias, address.As4()); err != nil {
			return fmt.Errorf("add %s: %w", text, err)
		}
		if err := set(socket, syscall.SIOCSIFNETMASK, alias, [4]byte{255, 255, 255, 255}); err != nil {
			return fmt.Errorf("limit %s: %w", text, err)
		}
	}
	return nil
}

func set(socket int, operation uintptr, alias string, address [4]byte) error {
	request := interfaceRequest{address: syscall.RawSockaddrInet4{Family: syscall.AF_INET, Addr: address}}
	copy(request.name[:syscall.IFNAMSIZ-1], alias)
	if _, _, code := syscall.Syscall(syscall.SYS_IOCTL, uintptr(socket), operation, uintptr(unsafe.Pointer(&request))); code != 0 {
		return code
	}
	return nil
}
