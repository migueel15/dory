package devnode

import (
	"errors"
	"fmt"
	"net"
)

// ReservedPorts are the ports of the main node, its mesh, its interface and
// the usual development server. Development instances never choose them.
var ReservedPorts = map[int]bool{
	7700: true,
	7710: true,
	7720: true,
	8080: true,
	8081: true,
	8082: true,
	5173: true,
}

// IsReservedPort reports whether port belongs to another program or node.
func IsReservedPort(port int) bool { return ReservedPorts[port] }

func portFree(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	ln.Close()
	return true
}

// PickPort reuses saved when it is free and allowed; otherwise it asks the
// kernel for another loopback port.
func PickPort(saved int, taken map[int]bool) (int, error) {
	if saved > 0 && !IsReservedPort(saved) && !taken[saved] && portFree(saved) {
		return saved, nil
	}
	for range 100 {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return 0, err
		}
		port := ln.Addr().(*net.TCPAddr).Port
		ln.Close()
		if !IsReservedPort(port) && !taken[port] {
			return port, nil
		}
	}
	return 0, errors.New("no hay ningún puerto libre para la instancia")
}

// AllocatePorts chooses the core and web ports, keeping them distinct.
func AllocatePorts(savedCore, savedWeb int) (int, int, error) {
	taken := map[int]bool{}
	core, err := PickPort(savedCore, taken)
	if err != nil {
		return 0, 0, err
	}
	taken[core] = true
	web, err := PickPort(savedWeb, taken)
	if err != nil {
		return 0, 0, err
	}
	return core, web, nil
}

// AllocateAndroidPorts also reserves the mesh port of an android instance.
func AllocateAndroidPorts(savedCore, savedWeb, savedMesh int) (int, int, int, error) {
	taken := map[int]bool{}
	core, err := PickPort(savedCore, taken)
	if err != nil {
		return 0, 0, 0, err
	}
	taken[core] = true
	web, err := PickPort(savedWeb, taken)
	if err != nil {
		return 0, 0, 0, err
	}
	taken[web] = true
	mesh, err := PickPort(savedMesh, taken)
	if err != nil {
		return 0, 0, 0, err
	}
	return core, web, mesh, nil
}
