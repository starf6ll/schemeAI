package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
)

func fixture(t testing.TB, upstream http.Handler) (http.Handler, string) {
	t.Helper()
	doc := "<!doctype html>" + strings.Repeat("<p>FreezerAI</p>", 64)
	site, err := loadSite(fstest.MapFS{
		"index.html": {Data: []byte(doc)}, "docs.html": {Data: []byte(doc)},
		"404.html": {Data: []byte("Missing page")}, "ui.mjs": {Data: []byte("export {};")},
	}, upstream)
	if err != nil {
		t.Fatal(err)
	}
	return site, doc
}

func TestStaticRoutes(t *testing.T) {
	site, _ := fixture(t, http.NotFoundHandler())
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/", 200}, {"GET", "/docs", 200}, {"HEAD", "/docs", 200},
		{"GET", "/guide?tab=1", 308}, {"GET", "/absent", 404}, {"HEAD", "/absent", 404},
		{"GET", "/404", 404}, {"POST", "/docs", 405}, {"GET", "/ui.mjs", 200},
	} {
		w := httptest.NewRecorder()
		site.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.code || (tc.method == "HEAD" && w.Body.Len() != 0) {
			t.Errorf("%s %s: got %d (%d bytes)", tc.method, tc.path, w.Code, w.Body.Len())
		}
		if tc.code == 308 && w.Header().Get("Location") != "/docs?tab=1" {
			t.Error(w.Header())
		}
		if tc.path == "/ui.mjs" && w.Header().Get("Content-Type") != contentTypes[".mjs"] {
			t.Error(w.Header())
		}
	}
}

func TestCompressionAndConditionalRequest(t *testing.T) {
	site, doc := fixture(t, http.NotFoundHandler())
	request := func(accept, etag string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Accept-Encoding", accept)
		r.Header.Set("If-None-Match", etag)
		site.ServeHTTP(w, r)
		return w
	}
	compressed := request("br, gzip", "")
	if compressed.Header().Get("Content-Encoding") != "gzip" || compressed.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatal(compressed.Header())
	}
	reader, err := gzip.NewReader(compressed.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	if data, err := io.ReadAll(reader); err != nil || string(data) != doc {
		t.Fatalf("decoded body mismatch: %v", err)
	}
	plain := request("gzip;q=0, *;q=1", "")
	tag := compressed.Header().Get("ETag")
	if plain.Body.String() != doc || tag == "" || plain.Header().Get("ETag") == tag {
		t.Fatal(plain.Header())
	}
	if w := request("gzip", tag); w.Code != 304 || w.Body.Len() != 0 {
		t.Fatal(w.Code)
	}
}

func TestGatewayStreamsAndForwardsRequest(t *testing.T) {
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.RequestURI() != "/v1/chat/completions?mode=test" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer example" || string(body) != "payload" {
			http.Error(w, "unexpected request", 400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	h, _ := fixture(t, gateway(target))
	site := httptest.NewServer(h)
	defer site.Close()
	defer close(release)
	r, _ := http.NewRequest("POST", site.URL+"/v1/chat/completions?mode=test", strings.NewReader("payload"))
	r.Header.Set("Authorization", "Bearer example")
	client := site.Client()
	client.Timeout = 2e9
	resp, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	prefix := make([]byte, len("data: first\n\n"))
	if _, err := io.ReadFull(resp.Body, prefix); err != nil || string(prefix) != "data: first\n\n" || resp.StatusCode != 200 {
		t.Fatalf("first SSE frame was not forwarded: %q, %v", prefix, err)
	}
}

func BenchmarkStaticHome(b *testing.B) {
	site, _ := fixture(b, http.NotFoundHandler())
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Accept-Encoding", "gzip")
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		site.ServeHTTP(httptest.NewRecorder(), r)
	}
}
