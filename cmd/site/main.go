package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var contentTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
	".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
}

type asset struct {
	body, gzipBody       []byte
	etag, gzipETag, mime string
}

func loadSite(files fs.FS, upstream http.Handler) (http.Handler, error) {
	assets := make(map[string]asset)
	if err := fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		ext := path.Ext(name)
		mime, supported := contentTypes[ext]
		if !supported || !entry.Type().IsRegular() {
			return nil
		}
		body, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		file := asset{body: body, etag: fmt.Sprintf(`"%x"`, sha256.Sum256(body)), mime: mime}
		switch ext {
		case ".html", ".css", ".js", ".mjs", ".svg", ".txt":
			var buf bytes.Buffer
			zip := gzip.NewWriter(&buf)
			_, _ = zip.Write(body) // bytes.Buffer writes cannot fail
			_ = zip.Close()
			if buf.Len() < len(body) {
				file.gzipBody = buf.Bytes()
				file.gzipETag = fmt.Sprintf(`"%x"`, sha256.Sum256(file.gzipBody))
			}
		}
		assets[name] = file
		return nil
	}); err != nil {
		return nil, err
	}
	for _, name := range []string{"index.html", "404.html"} {
		if _, ok := assets[name]; !ok {
			return nil, fmt.Errorf("missing %s; run npm run build", name)
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimRight(r.URL.Path, "/")
		if isGatewayRoute(p) {
			upstream.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if to, ok := map[string]string{"/guide": "/docs", "/account": "/dashboard"}[p]; ok {
			if r.URL.RawQuery != "" {
				to += "?" + r.URL.RawQuery
			}
			http.Redirect(w, r, to, http.StatusPermanentRedirect)
			return
		}
		name := strings.TrimPrefix(p, "/")
		if name == "" {
			name = "index.html"
		} else if path.Ext(name) == "" {
			name += ".html"
		}
		file, ok := assets[name]
		if !ok || name == "404.html" {
			writeNotFound(w, r, assets["404.html"])
			return
		}
		file.serve(w, r, name)
	}), nil
}

func isGatewayRoute(p string) bool {
	return p == "/health" || strings.HasPrefix(p, "/v1/") || strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/site-data/")
}

func (a asset) serve(w http.ResponseWriter, r *http.Request, name string) {
	h := w.Header()
	h.Set("Content-Type", a.mime)
	if path.Ext(name) == ".html" {
		h.Set("Cache-Control", "no-cache")
	} else {
		h.Set("Cache-Control", "public, max-age=300")
	}
	body, tag := a.body, a.etag
	if a.gzipBody != nil {
		h.Add("Vary", "Accept-Encoding")
		if r.Header.Get("Range") == "" && acceptsGzip(strings.Join(r.Header.Values("Accept-Encoding"), ",")) {
			h.Set("Content-Encoding", "gzip")
			body, tag = a.gzipBody, a.gzipETag
			h.Set("Content-Length", strconv.Itoa(len(body)))
		}
	}
	h.Set("ETag", tag)
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(body))
}

func acceptsGzip(value string) bool {
	wildcard := false
	for _, entry := range strings.Split(value, ",") {
		coding, params, _ := strings.Cut(strings.ToLower(entry), ";")
		coding = strings.TrimSpace(coding)
		if coding != "gzip" && coding != "*" {
			continue
		}
		allowed := true
		for _, param := range strings.Split(params, ";") {
			key, value, _ := strings.Cut(strings.TrimSpace(param), "=")
			if key == "q" {
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				allowed = err == nil && q > 0 && q <= 1
			}
		}
		if coding == "gzip" {
			return allowed
		}
		wildcard = allowed
	}
	return wildcard
}

func writeNotFound(w http.ResponseWriter, r *http.Request, a asset) {
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Content-Type", a.mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(a.body)))
	w.WriteHeader(http.StatusNotFound)
	if r.Method != http.MethodHead {
		_, _ = w.Write(a.body)
	}
}

func gateway(target *url.URL) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(req *httputil.ProxyRequest) {
			req.SetURL(target)
		},
		// Preserve streaming for chat completions and other API calls.
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			log.Printf("gateway unavailable: %v", err)
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"message":"FreezerAI gateway unavailable","type":"server_error"}}`))
		},
	}
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	target, err := url.Parse(env("GATEWAY_URL", "http://127.0.0.1:3001"))
	if err != nil || target.Hostname() == "" || (target.Scheme != "http" && target.Scheme != "https") || target.User != nil || (target.Path != "" && target.Path != "/") || target.RawQuery != "" || target.Fragment != "" {
		log.Fatal("GATEWAY_URL must be an HTTP(S) origin")
	}
	root := env("STATIC_DIR", "dist")
	handler, err := loadSite(os.DirFS(root), gateway(target))
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Addr: net.JoinHostPort(env("HOST", "127.0.0.1"), env("PORT", "3000")), Handler: handler,
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 65 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		log.Printf("FreezerAI site on http://%s (static: %s)", srv.Addr, root)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdown)
}
