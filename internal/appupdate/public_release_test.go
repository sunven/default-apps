package appupdate

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

func TestRateLimitedCheckUsesPublicRelease(t *testing.T) {
	payload := "release archive"
	digest := sha256.Sum256([]byte(payload))
	const releases = "/" + Repository + "/releases"
	const tag = "v0.1.10"
	for _, tc := range []struct {
		name, current, redirect, checksum string
		status                            int
		wantUpdate, wantError             bool
	}{
		{name: "shared quota exhausted", status: 403, current: "0.1.9", redirect: releases + "/tag/" + tag, wantUpdate: true},
		{name: "too many requests", status: 429, current: "0.1.9", redirect: releases + "/tag/" + tag, wantUpdate: true},
		{name: "same version", status: 403, current: "0.1.10", redirect: releases + "/tag/" + tag},
		{name: "older release", status: 403, current: "0.2.0", redirect: releases + "/tag/" + tag},
		{name: "prerelease", status: 403, current: "0.1.9", redirect: releases + "/tag/v0.2.0-beta.1", wantError: true},
		{name: "unexpected redirect", status: 403, current: "0.1.9", redirect: "/another/repo/releases/tag/" + tag, wantError: true},
		{name: "missing checksum", status: 403, current: "0.1.9", redirect: releases + "/tag/" + tag, checksum: "missing", wantError: true},
		{name: "invalid checksum", status: 403, current: "0.1.9", redirect: releases + "/tag/" + tag, checksum: "bad", wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var downloads atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/repos/" + Repository + "/releases/latest":
					w.Header().Set("X-RateLimit-Remaining", "0")
					w.WriteHeader(tc.status)
				case releases + "/latest":
					http.Redirect(w, r, tc.redirect, http.StatusFound)
				case releases + "/download/" + tag + "/SHA256SUMS":
					if tc.current != "0.1.9" {
						t.Error("fetched checksum without a newer release")
					}
					switch tc.checksum {
					case "missing":
						http.NotFound(w, r)
					case "bad":
						fmt.Fprintln(w, "invalid  "+artifactName)
					default:
						fmt.Fprintf(w, "%x  %s\n", digest, artifactName)
					}
				case releases + "/download/" + tag + "/" + artifactName:
					if r.Method == http.MethodHead {
						return
					}
					downloads.Add(1)
					io.WriteString(w, payload)
				default:
					t.Errorf("unexpected request to %q", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			p, err := NewProvider(server.Client(), server.URL)
			if err != nil {
				t.Fatal(err)
			}
			rel, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: tc.current, Platform: "darwin", Arch: "arm64"})
			if (err != nil) != tc.wantError || (rel != nil) != tc.wantUpdate {
				t.Fatalf("release = %v, error = %v", rel, err)
			}
			if !tc.wantUpdate {
				return
			}
			if rel.Version != "0.1.10" || rel.Verification == nil || rel.Verification.DigestAlgo != "sha256" || !bytes.Equal(rel.Verification.Digest, digest[:]) {
				t.Fatalf("unexpected release: %+v", rel)
			}
			if downloads.Load() != 0 {
				t.Fatal("downloaded archive during check")
			}
			var dst strings.Builder
			if err := p.Download(context.Background(), rel, &dst, nil); err != nil || dst.String() != payload {
				t.Fatalf("download = %q, error = %v", dst.String(), err)
			}
		})
	}
}

func TestDownloadWhenQuotaRunsOutAfterCheck(t *testing.T) {
	const payload = "release archive"
	const tag = "v0.1.10"
	sum := sha256.Sum256([]byte(payload))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host
		switch r.URL.Path {
		case "/repos/" + Repository + "/releases/latest":
			fmt.Fprintf(w, `{"tag_name":%q,"assets":[{"name":%q,"url":%q},{"name":"SHA256SUMS","url":%q}]}`, tag, artifactName, base+"/api-asset", base+"/checksums")
		case "/checksums":
			fmt.Fprintf(w, "%x  %s\n", sum, artifactName)
		case "/api-asset":
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(http.StatusForbidden)
		case "/" + Repository + "/releases/download/" + tag + "/" + artifactName:
			io.WriteString(w, payload)
		default:
			t.Errorf("unexpected request to %q", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	p, err := NewProvider(server.Client(), server.URL)
	if err != nil {
		t.Fatal(err)
	}
	r, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "0.1.9", Platform: "darwin", Arch: "arm64"})
	if err != nil || r == nil {
		t.Fatalf("release = %v, error = %v", r, err)
	}
	var dst strings.Builder
	if err := p.Download(context.Background(), r, &dst, nil); err != nil || dst.String() != payload {
		t.Fatalf("download = %q, error = %v", dst.String(), err)
	}
}
