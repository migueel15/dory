package devnode

import "testing"

func TestReservedPortsExcluded(t *testing.T) {
	for _, port := range []int{7700, 7710, 7720, 8080, 8081, 8082, 5173} {
		if !IsReservedPort(port) {
			t.Errorf("port %d must be reserved", port)
		}
	}
	for _, port := range []int{7701, 8123, 5174} {
		if IsReservedPort(port) {
			t.Errorf("port %d must not be reserved", port)
		}
	}
	core, web, err := AllocatePorts(7700, 8080)
	if err != nil {
		t.Fatal(err)
	}
	if core == web {
		t.Fatalf("core and web share port %d", core)
	}
	for _, port := range []int{core, web} {
		if IsReservedPort(port) {
			t.Fatalf("AllocatePorts chose reserved port %d", port)
		}
	}
	chosen, err := PickPort(7700, map[int]bool{})
	if err != nil {
		t.Fatal(err)
	}
	if chosen == 7700 || IsReservedPort(chosen) {
		t.Fatalf("PickPort reused reserved port %d", chosen)
	}
	core, web, mesh, err := AllocateAndroidPorts(7700, 8080, 7720)
	if err != nil {
		t.Fatal(err)
	}
	if core == web || core == mesh || web == mesh {
		t.Fatalf("android ports repeat: core=%d web=%d mesh=%d", core, web, mesh)
	}
	for _, port := range []int{core, web, mesh} {
		if IsReservedPort(port) {
			t.Fatalf("AllocateAndroidPorts chose reserved port %d", port)
		}
	}
	againCore, againWeb, againMesh, err := AllocateAndroidPorts(core, web, mesh)
	if err != nil {
		t.Fatal(err)
	}
	if againCore != core || againWeb != web || againMesh != mesh {
		t.Fatalf("AllocateAndroidPorts did not reuse free ports: %d,%d,%d", againCore, againWeb, againMesh)
	}
}
