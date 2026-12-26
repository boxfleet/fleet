//go:build !linux

package main

import "errors"

func addAddresses([]string) error {
	return errors.New("addresses can be added only on Linux")
}
