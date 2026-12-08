package dictation

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

const (
	cTranscribeStatusOK = 0

	cTranscribeStyleDefault  int32 = 0
	cTranscribeStyleVerbatim int32 = 1
	cTranscribeStyleClean    int32 = 2
)

// cTranscribeRunParams mirrors struct transcribe_run_params from transcribe.h (v0.6.0)
// on 64-bit platforms.
type cTranscribeRunParams struct {
	structSize      uint64
	task            int32
	timestamps      int32
	pnc             int32
	itn             int32
	diarize         int32
	language        *byte
	targetLanguage  *byte
	keepSpecialTags bool
	family          uintptr
	specKDrafts     int32
	vocabulary      uintptr
	nVocabulary     int32
	prompt          *byte
	prefix          *byte
	transcriptStyle int32
}

type transcribeLib struct {
	initBackendsDefault func() int32
	open                func(path *byte, loadParams, sessionParams uintptr, outSession *uintptr) int32
	sessionFree         func(session uintptr)
	runParamsInit       func(params *cTranscribeRunParams)
	run                 func(session uintptr, pcm *float32, nSamples int32, params *cTranscribeRunParams) int32
	fullText            func(session uintptr) *byte
	statusString        func(status int32) *byte
}

type transcribeNativeRuntime struct {
	mu       sync.Mutex
	libPath  string
	lib      *transcribeLib
	sessions map[string]uintptr
}

func (r *transcribeNativeRuntime) ensureLoaded(libPath string) (*transcribeLib, error) {
	if r.lib != nil && r.libPath == libPath {
		return r.lib, nil
	}
	handle, err := openTranscribeLib(libPath)
	if err != nil {
		return nil, fmt.Errorf("no se pudo cargar %s: %w", libPath, err)
	}
	lib := &transcribeLib{}
	purego.RegisterLibFunc(&lib.initBackendsDefault, handle, "transcribe_init_backends_default")
	purego.RegisterLibFunc(&lib.open, handle, "transcribe_open")
	purego.RegisterLibFunc(&lib.sessionFree, handle, "transcribe_session_free")
	purego.RegisterLibFunc(&lib.runParamsInit, handle, "transcribe_run_params_init")
	purego.RegisterLibFunc(&lib.run, handle, "transcribe_run")
	purego.RegisterLibFunc(&lib.fullText, handle, "transcribe_full_text")
	purego.RegisterLibFunc(&lib.statusString, handle, "transcribe_status_string")

	if st := lib.initBackendsDefault(); st != cTranscribeStatusOK {
		return nil, fmt.Errorf("transcribe_init_backends_default: %s", lib.errString(st))
	}
	r.lib = lib
	r.libPath = libPath
	if r.sessions == nil {
		r.sessions = map[string]uintptr{}
	}
	return lib, nil
}

func (l *transcribeLib) errString(status int32) string {
	if l.statusString == nil {
		return fmt.Sprintf("status %d", status)
	}
	return cStringToGo(l.statusString(status))
}

func (r *transcribeNativeRuntime) transcribeWAV(libPath, modelPath string, wav []byte, style, language string) (string, error) {
	pcm, err := decodeWAVToFloat32(wav)
	if err != nil {
		return "", err
	}
	if len(pcm) == 0 {
		return "", nil
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	lib, err := r.ensureLoaded(libPath)
	if err != nil {
		return "", err
	}

	session, ok := r.sessions[modelPath]
	if !ok {
		cModel := append([]byte(modelPath), 0)
		var out uintptr
		st := lib.open(&cModel[0], 0, 0, &out)
		runtime.KeepAlive(cModel)
		if st != cTranscribeStatusOK || out == 0 {
			return "", fmt.Errorf("transcribe_open: %s", lib.errString(st))
		}
		r.sessions[modelPath] = out
		session = out
	}

	var params cTranscribeRunParams
	lib.runParamsInit(&params)
	if params.structSize != uint64(unsafe.Sizeof(params)) {
		return "", fmt.Errorf("transcribe_run_params ABI mismatch: lib=%d go=%d", params.structSize, unsafe.Sizeof(params))
	}

	if normalizeTranscriptStyle(style) == "verbatim" {
		params.transcriptStyle = cTranscribeStyleVerbatim
	} else {
		params.transcriptStyle = cTranscribeStyleClean
	}

	var cLang []byte
	if lang := strings.TrimSpace(language); lang != "" && lang != "auto" {
		cLang = append([]byte(lang), 0)
		params.language = &cLang[0]
	}

	st := lib.run(session, &pcm[0], int32(len(pcm)), &params)
	runtime.KeepAlive(cLang)
	runtime.KeepAlive(pcm)
	runtime.KeepAlive(&params)
	if st != cTranscribeStatusOK {
		return "", fmt.Errorf("transcribe_run: %s", lib.errString(st))
	}

	text := cStringToGo(lib.fullText(session))
	return strings.TrimSpace(text), nil
}

func cStringToGo(ptr *byte) string {
	if ptr == nil {
		return ""
	}
	var n int
	for *(*byte)(unsafe.Add(unsafe.Pointer(ptr), n)) != 0 {
		n++
	}
	if n == 0 {
		return ""
	}
	return string(unsafe.Slice(ptr, n))
}

// decodeWAVToFloat32 parses a RIFF/WAVE file (16-bit PCM or 32-bit IEEE float)
// into mono float32 samples normalized to [-1, 1].
func decodeWAVToFloat32(data []byte) ([]float32, error) {
	if len(data) < 12 || string(data[0:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return nil, errors.New("archivo WAV no válido")
	}
	var (
		audioFormat   uint16
		numChannels   uint16
		bitsPerSample uint16
		hasFmt        bool
		pcmData       []byte
	)
	offset := 12
	for offset+8 <= len(data) {
		chunkID := string(data[offset : offset+4])
		chunkSize := int(binary.LittleEndian.Uint32(data[offset+4 : offset+8]))
		offset += 8
		if chunkSize < 0 || offset+chunkSize > len(data) {
			chunkSize = len(data) - offset
		}
		chunk := data[offset : offset+chunkSize]
		switch chunkID {
		case "fmt ":
			if len(chunk) >= 16 {
				audioFormat = binary.LittleEndian.Uint16(chunk[0:2])
				numChannels = binary.LittleEndian.Uint16(chunk[2:4])
				bitsPerSample = binary.LittleEndian.Uint16(chunk[14:16])
				hasFmt = true
			}
		case "data":
			pcmData = chunk
		}
		offset += chunkSize
		if chunkSize%2 == 1 {
			offset++
		}
	}
	if !hasFmt || len(pcmData) == 0 || numChannels == 0 {
		return nil, errors.New("WAV sin datos PCM válidos")
	}

	channels := int(numChannels)
	switch {
	case audioFormat == 1 && bitsPerSample == 16:
		frameBytes := 2 * channels
		frames := len(pcmData) / frameBytes
		out := make([]float32, frames)
		for i := range frames {
			var sum float32
			base := i * frameBytes
			for ch := range channels {
				s := int16(binary.LittleEndian.Uint16(pcmData[base+ch*2 : base+ch*2+2]))
				sum += float32(s) / 32768.0
			}
			out[i] = sum / float32(channels)
		}
		return out, nil
	case audioFormat == 3 && bitsPerSample == 32:
		frameBytes := 4 * channels
		frames := len(pcmData) / frameBytes
		out := make([]float32, frames)
		for i := range frames {
			var sum float32
			base := i * frameBytes
			for ch := range channels {
				bits := binary.LittleEndian.Uint32(pcmData[base+ch*4 : base+ch*4+4])
				sum += math.Float32frombits(bits)
			}
			out[i] = sum / float32(channels)
		}
		return out, nil
	default:
		return nil, fmt.Errorf("formato WAV no soportado (format=%d, bits=%d)", audioFormat, bitsPerSample)
	}
}
