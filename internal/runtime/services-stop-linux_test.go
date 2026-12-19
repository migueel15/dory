//go:build linux

package runtime

import (
	"net"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// A service started like StartService (sh wrapper, own session, marked) stops.
func TestStopServiceWithWrapperShell(t *testing.T) {
	m, _ := manager(t)
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 missing")
	}
	thread := "test-stop-" + data.NewThreadID()
	cmd := exec.Command("/bin/sh", "-c", "python3 -m http.server 0 --bind 127.0.0.1; true")
	cmd.Env = append(threadEnv(os.Environ(), thread), serviceMarker)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go cmd.Wait()
	var service Service
	for i := 0; i < 50 && service.PID == 0; i++ {
		time.Sleep(100 * time.Millisecond)
		for _, s := range m.ThreadServices(thread) {
			service = s
		}
	}
	if service.PID == 0 {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		t.Fatal("service not listed")
	}
	address := "127.0.0.1:" + strconv.Itoa(service.Port)
	conn, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		t.Fatal(err)
	}
	conn.Close()
	if err := m.StopService(thread, service.PID); err != nil {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		t.Fatal(err)
	}

	for range 50 {
		if len(m.ThreadServices(thread)) == 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if len(m.ThreadServices(thread)) != 0 {
		t.Fatal("still listed")
	}
	if c, err := net.DialTimeout("tcp", address, time.Second); err == nil {
		c.Close()
		t.Fatal("port still open")
	}
}
