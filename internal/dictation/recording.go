package dictation

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/migueel15/dory/internal/apperr"
)

// transcribeRecording adapts the phone's completed WAV to a streaming worker.
// The HTTP handler limits the multipart upload to 12 MiB. Only the worker on
// loopback needs a WebSocket; Android can finish with the WebView suspended.
func transcribeRecording(w http.ResponseWriter, r *http.Request, worker *nemoWorker) error {
	file, _, err := r.FormFile("file")
	if err != nil {
		return apperr.New(apperr.Invalid, "missing dictation audio")
	}
	defer file.Close()
	wav, err := io.ReadAll(file)
	if err != nil {
		return err
	}
	// Both Dory recorders write a canonical WAV with a 44-byte header.
	le := binary.LittleEndian
	if len(wav) <= 44 || len(wav)%2 != 0 || string(wav[:4]) != "RIFF" ||
		int(le.Uint32(wav[4:])) != len(wav)-8 || string(wav[8:16]) != "WAVEfmt " ||
		le.Uint32(wav[16:]) != 16 || le.Uint16(wav[20:]) != 1 || le.Uint16(wav[22:]) != 1 ||
		le.Uint32(wav[24:]) != 16000 || le.Uint16(wav[34:]) != 16 ||
		string(wav[36:40]) != "data" || int(le.Uint32(wav[40:])) != len(wav)-44 {
		return apperr.New(apperr.Invalid, "expected a 16 kHz mono PCM16 WAV recording")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	socket, _, err := websocket.Dial(ctx, "ws://"+worker.address.Host+"/v1/audio/transcriptions/realtime",
		&websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + worker.token}}})
	if err != nil {
		return err
	}
	defer socket.CloseNow()
	if err := socket.Write(ctx, websocket.MessageText, []byte(`{"type":"session.update","session":{"sample_rate":16000,"language":"es-ES"}}`)); err != nil {
		return err
	}

	var parts []string
	var tail strings.Builder
	started := false
	for {
		var event struct{ Type, Delta, Transcript string }
		if err := wsjson.Read(ctx, socket, &event); err != nil {
			return err
		}
		switch {
		case event.Type == "session.updated" && !started:
			started = true
			// Drain partial results while sending, so neither socket buffer
			// can block the other direction on long recordings.
			go func() {
				pcm := wav[44:]
				for len(pcm) > 0 {
					n := min(len(pcm), 16000) // half a second
					if socket.Write(ctx, websocket.MessageBinary, pcm[:n]) != nil {
						cancel()
						return
					}
					pcm = pcm[n:]
				}
				if socket.Write(ctx, websocket.MessageText, []byte(`{"type":"input_audio_buffer.commit"}`)) != nil {
					cancel()
				}
			}()
		case strings.HasSuffix(event.Type, ".delta"):
			tail.WriteString(event.Delta)
		case strings.HasSuffix(event.Type, ".completed"):
			parts = append(parts, event.Transcript)
			tail.Reset()
		case event.Type == "input_audio_buffer.committed" && started:
			parts = append(parts, tail.String())
			w.Header().Set("Content-Type", "application/json")
			return json.NewEncoder(w).Encode(map[string]string{"text": strings.TrimSpace(strings.Join(parts, " "))})
		case event.Type == "error":
			return errors.New("streaming model failed to transcribe recording")
		}
	}
}
