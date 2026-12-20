package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// recorder is a handler which records the requests it serves.
type recorder struct {
	paths []string
}

func (r *recorder) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	r.paths = append(r.paths, req.URL.Path)
	w.WriteHeader(http.StatusOK)
}

func TestNoCache(t *testing.T) {
	rec := &recorder{}
	h := &NoCache{H: rec}

	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://example.com/", nil))

	if got := w.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("Cache-Control = %q, want %q", got, "no-cache")
	}
	if w.Code != http.StatusOK {
		t.Errorf("status = %v, want %v", w.Code, http.StatusOK)
	}
	if len(rec.paths) != 1 {
		t.Errorf("the wrapped handler was called %v times, want 1", len(rec.paths))
	}
}

func TestCache(t *testing.T) {
	tests := []struct {
		name   string
		maxAge time.Duration
		want   string
	}{
		{"30 minutes", 30 * time.Minute, "max-age=1800, public"},
		{"zero", 0, "max-age=0, public"},
		{"negative is clamped to zero", -5 * time.Second, "max-age=0, public"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := NewCache(&recorder{}, tt.maxAge)

			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://example.com/", nil))

			if got := w.Header().Get("Cache-Control"); got != tt.want {
				t.Errorf("Cache-Control = %q, want %q", got, tt.want)
			}

			// The last modification time must be a valid HTTP date.
			lm := w.Header().Get("Last-Modified")
			if lm == "" {
				t.Fatal("Last-Modified header not set")
			}
			if _, err := http.ParseTime(lm); err != nil {
				t.Errorf("Last-Modified = %q is not a valid HTTP date: %v", lm, err)
			}
		})
	}
}

func TestIndexFile(t *testing.T) {
	tests := []struct {
		path string
		want string
	}{
		{"", "/master.html"},
		{"/", "/master.html"},
		{"/player.html", "/player.html"},
		{"/js/player.mjs", "/js/player.mjs"},
	}

	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			rec := &recorder{}
			h := &IndexFile{H: rec, Index: "/master.html"}

			req := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
			req.URL.Path = tt.path
			h.ServeHTTP(httptest.NewRecorder(), req)

			if len(rec.paths) != 1 {
				t.Fatalf("the wrapped handler was called %v times, want 1", len(rec.paths))
			}
			if got := rec.paths[0]; got != tt.want {
				t.Errorf("served path = %q, want %q", got, tt.want)
			}
		})
	}
}
