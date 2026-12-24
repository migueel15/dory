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
}
