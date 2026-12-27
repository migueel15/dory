package api

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
)

var blockedImage = errors.New("image unavailable")

func publicImageIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.Zone() != "" {
		return false
	}
	if ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, prefix := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4", "168.63.129.16/32", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"} {
		if netip.MustParsePrefix(prefix).Contains(ip) {
			return false
		}
	}
	return true
}

func downloadImage(ctx context.Context, src string) ([]byte, error) {
	u, err := url.Parse(src)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || strings.Contains(u.Host, "%") {
		return nil, blockedImage
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if !strings.ContainsAny(host, ".:") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") {
		return nil, blockedImage
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
	if err != nil {
		return nil, blockedImage
	}
	req.Header.Set("User-Agent", "")
	req.Header.Set("Accept", "image/*")
	// No proxy, cookie jar or second DNS resolution. TLS still verifies the original host.
	tr := &http.Transport{DisableCompression: true, DisableKeepAlives: true, MaxResponseHeaderBytes: 32768,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			name, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, blockedImage
			}
			ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", name)
			if err != nil || len(ips) == 0 {
				return nil, blockedImage
			}
			local, err := net.InterfaceAddrs()
			if err != nil {
				return nil, blockedImage
			}
			for _, ip := range ips {
				for _, addr := range local {
					if subnet, ok := addr.(*net.IPNet); ok && subnet.Contains(ip.AsSlice()) {
						return nil, blockedImage
					}
				}
				if !publicImageIP(ip) {
					return nil, blockedImage
				}
			}
			for _, ip := range ips {
				conn, err := (&net.Dialer{}).DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
			}
			return nil, blockedImage
		}}
	res, err := tr.RoundTrip(req)
	if err != nil {
		return nil, blockedImage
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.ContentLength > app.ImageLimit {
		return nil, blockedImage
	}
	return app.ReadImageBytes(res.Body)
}

func workspaceImage(dir, doc, src string) ([]byte, error) {
	src, _, _ = strings.Cut(src, "#")
	src, _, _ = strings.Cut(src, "?")
	src, err := url.PathUnescape(src)
	if err != nil || src == "" || strings.HasPrefix(src, "//") || strings.Contains(strings.TrimPrefix(src, filepath.VolumeName(src)), ":") || strings.Contains(src, "\\") {
		return nil, blockedImage
	}
	if filepath.IsAbs(doc) {
		doc, err = filepath.Rel(dir, doc)
		if err != nil || !filepath.IsLocal(doc) {
			return nil, blockedImage
		}
	}
	if filepath.IsAbs(src) {
		rel, err := filepath.Rel(dir, src)
		if err == nil && filepath.IsLocal(rel) {
			src = rel
		} else {
			src = strings.TrimPrefix(src, "/")
		}
	} else {
		src = filepath.Join(filepath.Dir(doc), src)
	}
	if !filepath.IsLocal(src) {
		return nil, blockedImage
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	info, err := root.Stat(src)
	if err != nil || !info.Mode().IsRegular() || info.Size() > app.ImageLimit {
		return nil, blockedImage
	}
	f, err := root.Open(src)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return app.ReadImageBytes(f)
}

func sendImage(w http.ResponseWriter, b []byte, err error) {
	if err != nil {
		http.Error(w, "Imagen no disponible", 404)
		return
	}
	typ := app.ImageType(b)
	if typ == "" {
		http.Error(w, "Invalid image", 400)
		return
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = w.Write(b)
}

type imageRequest struct {
	Src, Document string
	Download      bool
}

func imageInput(w http.ResponseWriter, r *http.Request) (imageRequest, bool) {
	var in imageRequest
	if r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&in) != nil || in.Src == "" {
		http.Error(w, "Invalid image", 400)
		return in, false
	}
	return in, true
}

func (s *Server) mountImages(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/threads/{id}/image", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		in, ok := imageInput(w, r)
		if !ok {
			return
		}
		if s.Runtime == nil || t.Mode == "chat" {
			http.NotFound(w, r)
			return
		}
		dir, err := s.Runtime.Dir(r.Context(), t.ID)
		if err != nil || dir == "" {
			http.NotFound(w, r)
			return
		}
		b, err := workspaceImage(dir, in.Document, in.Src)
		sendImage(w, b, err)
	}))
	mux.HandleFunc("POST /api/images/remote", func(w http.ResponseWriter, r *http.Request) {
		in, ok := imageInput(w, r)
		if !ok {
			return
		}
		b, err := s.Artifacts.LocalImage(in.Src, true)
		if err != nil && in.Download {
			b, err = downloadImage(r.Context(), in.Src)
			if err == nil {
				_, err = s.Artifacts.StoreImage(b, in.Src)
			}
		}
		sendImage(w, b, err)
	})
	mux.HandleFunc("POST /api/images", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Content-Type") != "application/octet-stream" {
			http.Error(w, "Invalid upload", 400)
			return
		}
		b, err := app.ReadImageBytes(r.Body)
		if err != nil {
			http.Error(w, "Invalid image", 400)
			return
		}
		hash, err := s.Artifacts.StoreImage(b, "")
		reply(w, r, 201, map[string]string{"src": "dory-image:" + hash}, err)
	})
	mux.HandleFunc("GET /api/images/{hash}", func(w http.ResponseWriter, r *http.Request) {
		b, err := s.Artifacts.Image(r.Context(), r.PathValue("hash"))
		sendImage(w, b, err)
	})
}
