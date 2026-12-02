package appupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"golang.org/x/mod/semver"
)

func stableTag(tag string) bool {
	return tag != "" && semver.Canonical(tag) == tag && semver.Prerelease(tag) == ""
}

// Use the public latest-release redirect only to select a tag. All subsequent
// requests use that tag, even if a new version is published during the update.
func (p requiredChecksum) checkPublicRelease(ctx context.Context, req updater.CheckRequest) (*updater.Release, error) {
	client := *p.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	latest, err := http.NewRequestWithContext(ctx, http.MethodHead, p.webReleases+"/latest", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(latest)
	if err != nil {
		return nil, err
	}
	resp.Body.Close()
	loc, err := resp.Location()
	if resp.StatusCode < 300 || resp.StatusCode >= 400 || err != nil {
		return nil, errors.New("无法从公开发布页确认最新版本，请稍后重试。")
	}
	tag, ok := strings.CutPrefix(loc.String(), p.webReleases+"/tag/")
	if !ok || !stableTag(tag) {
		return nil, errors.New("公开发布页未指向此仓库的正式版本。")
	}
	if semver.Compare(tag, "v"+strings.TrimPrefix(req.CurrentVersion, "v")) <= 0 {
		return nil, nil
	}
	if req.Platform != "darwin" || req.Arch != "arm64" {
		return nil, errors.New("本轮更新仅支持 macOS Apple Silicon。")
	}
	assets := p.webReleases + "/download/" + tag + "/"
	sums, err := p.publicAsset(ctx, http.MethodGet, assets+"SHA256SUMS")
	if err != nil {
		return nil, err
	}
	defer sums.Body.Close()
	// The release script publishes one sha256sum line for the macOS ZIP.
	const maxSize = 4096
	body, err := io.ReadAll(io.LimitReader(sums.Body, maxSize+1))
	if err != nil {
		return nil, err
	}
	fields := strings.Fields(string(body))
	if len(body) > maxSize || len(fields) != 2 || fields[1] != artifactName || len(fields[0]) != 2*sha256.Size {
		return nil, errInvalidChecksum
	}
	digest, err := hex.DecodeString(fields[0])
	if err != nil {
		return nil, errInvalidChecksum
	}
	archiveURL := assets + artifactName
	archive, err := p.publicAsset(ctx, http.MethodHead, archiveURL)
	if err != nil {
		return nil, err
	}
	archive.Body.Close()
	return &updater.Release{
		Version: strings.TrimPrefix(tag, "v"), Channel: "stable", Notes: "可点「打开发布页」查看此版本的更新说明。",
		Artifact:     updater.Artifact{Filename: artifactName, Filetype: "zip", Platform: req.Platform, Arch: req.Arch, Size: max(0, archive.ContentLength)},
		Verification: &updater.Verification{DigestAlgo: "sha256", Digest: digest},
		Metadata:     map[string]any{"github.asset.url": archiveURL},
	}, nil
}

func (p requiredChecksum) publicAsset(ctx context.Context, method, endpoint string) (*http.Response, error) {
	r, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := p.client.Do(r)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("无法读取更新附件 %s（HTTP %d）。", path.Base(r.URL.Path), resp.StatusCode)
	}
	return resp, nil
}
